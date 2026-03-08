const express = require("express");
const mongoose = require("mongoose");
const cors = require("cors");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const OpenAI = require("openai");

const app = express();

// ============================
// Middleware
// ============================
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const uploadDir = path.join(__dirname, "uploads");
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir);
app.use("/uploads", express.static(uploadDir));

// ============================
// MongoDB Connection
// ============================
mongoose.connect("mongodb://127.0.0.1:27017/fooddonet")
.then(() => console.log("✅ MongoDB Connected to fooddonet database"))
.catch((err) => console.log("❌ MongoDB Connection Error:", err));

// ============================
// OpenAI Setup
// ============================
const apiKey = process.env.OPENAI_API_KEY || "YOUR_OPENAI_API_KEY_HERE"; 
let openai = null;

if (apiKey && apiKey !== "YOUR_OPENAI_API_KEY_HERE") {
    openai = new OpenAI({ apiKey: apiKey });
    console.log("✅ OpenAI Initialized");
} else {
    console.log("⚠️ No OpenAI API Key found. AI Search will use smart local simulation.");
}

// Helper: Get embedding
async function getEmbedding(text) {
    if (!openai) return []; 
    try {
        const response = await openai.embeddings.create({ model: "text-embedding-3-small", input: text });
        return response.data[0].embedding;
    } catch (err) {
        console.error("Embedding Generation Error:", err.message);
        return [];
    }
}

// ============================
// Schemas
// ============================
const userSchema = new mongoose.Schema({
    name: String, email: String, mobile: String, address: String, 
    pincode: String, role: String, password: String, photo: String,
    embedding: { type: [Number] } // NEW: Vector Embedding for Users
});
const User = mongoose.model("users", userSchema);

const donationSchema = new mongoose.Schema({
    foodName: { type: String, required: true, trim: true },
    desc: { type: String, required: true, trim: true },
    qty: { type: String, required: true, trim: true }, // kg, specs, numbers
    expiry: { type: Date },
    location: { type: String, required: true, trim: true },
    status: { type: String, enum: ['Reviewing', 'Available', 'Reserved', 'Delivered'], default: 'Reviewing' },
    icon: { type: String, default: '🍲' },
    donorId: { type: String, required: true },
    donorName: { type: String, required: true, trim: true },
    date: { type: Date, default: Date.now },
    photo: { type: String, trim: true },
    embedding: { type: [Number] } // Vector Embeddings for Food
});
const Donation = mongoose.model("donations", donationSchema);

// ============================
// Multer Setup
// ============================
const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, uploadDir),
    filename: (req, file, cb) => cb(null, Date.now() + "-" + file.originalname.replace(/\s+/g, '_'))
});
const upload = multer({ storage });

// ============================
// USER APIs (Now with Embeddings)
// ============================
app.post("/register", upload.single("photo"), async (req, res) => {
    try {
        const { name, email, mobile, address, pincode, role, password } = req.body;
        const photo = req.file ? req.file.filename : "";

        const existingUser = await User.findOne({ $or: [{ email }, { mobile }] });
        if (existingUser) return res.status(400).json({ message: "User already exists" });

        // Generate Vector Embedding for User
        const semanticText = `User Profile: Name: ${name}. Email: ${email}. Mobile: ${mobile}. Role: ${role}.`;
        const embedding = await getEmbedding(semanticText);

        const newUser = new User({ name, email, mobile, address, pincode, role, password, photo, embedding: embedding.length ? embedding : undefined });
        await newUser.save();

        res.json({ message: "Registration Successful", user: newUser });
    } catch (error) { res.status(500).json({ message: "Registration Failed", error: error.message }); }
});

app.put("/users/:id", async (req, res) => {
    try {
        const { name, email, mobile, role } = req.body;
        
        // Update Vector Embedding when user is edited
        const semanticText = `User Profile: Name: ${name}. Email: ${email}. Mobile: ${mobile}. Role: ${role}.`;
        const embedding = await getEmbedding(semanticText);

        const user = await User.findByIdAndUpdate(
            req.params.id,
            { $set: { name, email, mobile, role, embedding: embedding.length ? embedding : undefined } },
            { returnDocument: 'after' }
        );
        res.json({ message: "User updated successfully", user });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/login", async (req, res) => {
    try {
        const user = await User.findOne({ $or: [{ email: req.body.identifier }, { mobile: req.body.identifier }] });
        if (!user) return res.status(404).json({ message: "User not found" });
        if (user.password !== req.body.password) return res.status(401).json({ message: "Incorrect password" });
        res.json({ message: "Login successful", user });
    } catch (error) { res.status(500).json({ message: "Login failed", error: error.message }); }
});

app.get("/users", async (req, res) => {
    try { res.json(await User.find()); } catch (error) { res.status(500).json({ error: error.message }); }
});

app.get("/users/:id", async (req, res) => {
    try { res.json(await User.findById(req.params.id)); } catch (error) { res.status(500).json({ error: error.message }); }
});

app.delete("/users/:id", async (req, res) => {
    try { await User.findByIdAndDelete(req.params.id); res.json({ message: "User deleted" }); } catch (err) { res.status(500).json({ error: err.message }); }
});

// ============================
// DONATION APIs (Now tracking Qty/Status in Embeddings)
// ============================
app.get("/donations", async (req, res) => {
    try { res.json(await Donation.find().sort({date: -1})); } catch (err) { res.status(500).json({ error: err.message }); }
});

app.get("/donations/:id", async (req, res) => {
    try { res.json(await Donation.findById(req.params.id)); } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post("/donations", upload.any(), async (req, res) => {
    try {
        const { foodName, foodDesc, foodQty, foodExpiry, foodLocation, donorId, donorName } = req.body;
        let uploadedPhoto = req.files && req.files.length > 0 ? req.files[0].filename : undefined;

        // Expanded Semantic Text including specs, kg, and status
        const semanticText = `Food Donation: ${foodName}. Description: ${foodDesc}. Quantity and Specs: ${foodQty}. Status: Available. Location: ${foodLocation}.`;
        const embedding = await getEmbedding(semanticText);

        const donation = new Donation({
            foodName, desc: foodDesc, qty: foodQty, expiry: foodExpiry || undefined, location: foodLocation,
            donorId, donorName, photo: uploadedPhoto, status: "Available",
            embedding: embedding.length ? embedding : undefined
        });

        await donation.save();
        res.status(201).json({ message: "Donation created", donation });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put("/donations/:id", async (req, res) => {
    try {
        const updates = req.body;
        
        // Re-calculate embedding on update so Status/Qty changes are searchable
        const semanticText = `Food Donation: ${updates.foodName}. Description: ${updates.desc}. Quantity and Specs: ${updates.qty}. Status: ${updates.status || 'Reviewing'}. Location: ${updates.location}.`;
        const embedding = await getEmbedding(semanticText);

        const donation = await Donation.findByIdAndUpdate(
            req.params.id,
            { $set: { ...updates, embedding: embedding.length ? embedding : undefined } },
            { returnDocument: 'after' }
        );
        res.json({ message: "Updated", donation });
    } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete("/donations/:id", async (req, res) => {
    try { await Donation.findByIdAndDelete(req.params.id); res.json({ message: "Deleted" }); } catch (err) { res.status(500).json({ error: err.message }); }
});


// ============================
// ✨ OMNI RAG SEARCH (Searches Users AND Donations)
// ============================
app.post("/api/rag-search", async (req, res) => {
    try {
        const { query, role } = req.body;
        if (!query) return res.status(400).json({ error: "Query is required" });

        let topDonations = [];
        let topUsers = [];
        let aiAnswer = "I'm sorry, I couldn't find a proper answer.";

        const lowerQuery = query.toLowerCase();
        const isGeneralQuery = lowerQuery.includes("what") || lowerQuery.includes("all") || lowerQuery.includes("list");

        if (openai) {
            // --- REAL AI VECTOR MODE ---
            const queryEmbedding = await getEmbedding(query);
            
            // Helper function for Cosine Similarity
            const similarity = (vecA, vecB) => {
                const dot = vecA.reduce((sum, a, i) => sum + a * vecB[i], 0);
                const magA = Math.sqrt(vecA.reduce((sum, a) => sum + a * a, 0));
                const magB = Math.sqrt(vecB.reduce((sum, b) => sum + b * b, 0));
                return magA && magB ? dot / (magA * magB) : 0;
            };

            // 1. Search Donations
            const allDonations = await Donation.find({ embedding: { $exists: true, $ne: [] } });
            if (isGeneralQuery) {
                topDonations = await Donation.find({status: "Available"}).sort({date: -1}).limit(5);
            } else {
                topDonations = allDonations.map(d => ({ doc: d, score: similarity(queryEmbedding, d.embedding) }))
                    .sort((a, b) => b.score - a.score).filter(r => r.score > 0.7).slice(0, 5).map(r => r.doc);
            }

            // 2. Search Users (ONLY if Admin)
            if (role === 'Admin' && !isGeneralQuery) {
                const allUsers = await User.find({ embedding: { $exists: true, $ne: [] } });
                topUsers = allUsers.map(u => ({ doc: u, score: similarity(queryEmbedding, u.embedding) }))
                    .sort((a, b) => b.score - a.score).filter(r => r.score > 0.75).slice(0, 5).map(r => r.doc);
            }

            // 3. Generate LLM Response based on combined context
            const donationContext = topDonations.map(d => `- ${d.foodName} (${d.qty}). Status: ${d.status}. Location: ${d.location}`).join("\n");
            const userContext = topUsers.map(u => `- ${u.name}. Role: ${u.role}. Email: ${u.email}. Mobile: ${u.mobile}`).join("\n");

            const prompt = `You are a helpful AI assistant for a Food Donation Platform. The user asked: "${query}". 
            Based ONLY on the following database records, provide a friendly answer. If you found users, mention them. If you found food, mention it.
            
            Food Found:
            ${donationContext || "None"}
            
            Users Found:
            ${userContext || "None"}`;

            const chatResponse = await openai.chat.completions.create({
                model: "gpt-3.5-turbo",
                messages: [{ role: "user", content: prompt }],
                max_tokens: 150
            });
            aiAnswer = chatResponse.choices[0].message.content;

        } else {
            // --- LOCAL SIMULATION MODE ---
            const words = query.split(/\s+/).filter(w => w.length > 2);
            const regexArray = words.map(w => new RegExp(w, 'i'));

            if (isGeneralQuery) {
                topDonations = await Donation.find({status: "Available"}).sort({date: -1}).limit(5);
            } else {
                // Search Donations by Name, Desc, Qty (kg/specs), Status, Location
                topDonations = await Donation.find({
                    $or: [ 
                        { foodName: { $in: regexArray } }, 
                        { desc: { $in: regexArray } }, 
                        { location: { $in: regexArray } },
                        { qty: { $in: regexArray } },
                        { status: { $in: regexArray } }
                    ]
                }).limit(5);

                // Search Users by Name, Email, Mobile, Role (Only for Admins)
                if (role === 'Admin') {
                    topUsers = await User.find({
                        $or: [
                            { name: { $in: regexArray } },
                            { email: { $in: regexArray } },
                            { mobile: { $in: regexArray } },
                            { role: { $in: regexArray } }
                        ]
                    }).limit(5);
                }
            }

            if (topDonations.length > 0 || topUsers.length > 0) {
                aiAnswer = `(Simulated AI) I found some results! Check the filtered tables below to see the matched records.`;
            } else {
                aiAnswer = `(Simulated AI) I'm sorry, I couldn't find any matches for "${query}".`;
            }
        }

        res.json({ answer: aiAnswer, donationResults: topDonations, userResults: topUsers });

    } catch (err) {
        console.error("RAG Pipeline Error:", err);
        res.status(500).json({ error: "Failed to process AI search." });
    }
});


// Start Server
app.listen(5000, () => {
    console.log(`🚀 Server running on http://localhost:5000`);
});