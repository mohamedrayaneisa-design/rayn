import express from "express";
import { createServer as createViteServer } from "vite";
import pg from "pg";
import dotenv from "dotenv";
import cors from "cors";

dotenv.config();

const { Pool } = pg;

// Use the provided connection string, but ensure it's robust.
// Removing channel_binding=require as it can sometimes cause issues in certain environments.
const DATABASE_URL = process.env.DATABASE_URL || "postgresql://neondb_owner:npg_mPhdColyO2c4@ep-raspy-feather-ajrtnyas-pooler.c-3.us-east-2.aws.neon.tech/neondb?sslmode=require";

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: {
    rejectUnauthorized: false, // Allow self-signed certs if needed (common for Neon/Heroku)
  },
});

async function initDb() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS utilisateurs (
        id SERIAL PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'Technicien',
        security_question TEXT,
        security_answer TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS ont_records (
        id TEXT PRIMARY KEY,
        msan TEXT,
        location TEXT,
        sn TEXT,
        version TEXT,
        vendor_id TEXT,
        status TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    
    // Create default admin if not exists
    const adminCheck = await pool.query("SELECT * FROM utilisateurs WHERE username = 'admin'");
    if (adminCheck.rows.length === 0) {
      await pool.query(
        "INSERT INTO utilisateurs (username, password, role) VALUES ($1, $2, $3)",
        ["admin", "admin", "Super Admin"]
      );
      console.log("Default admin created");
    }
    
    console.log("Database initialized successfully");
  } catch (err) {
    console.error("Database initialization error:", err);
    // Do not crash the server, but log the error. 
    // The app will start, but DB calls will fail.
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Robust CORS configuration
  app.use(cors({
    origin: '*', // Allow all origins (including Netlify)
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
  }));
  
  // Enable pre-flight requests for all routes
  app.options(/.*/, cors());
  
  app.use(express.json());



  // Initialize DB
  await initDb();

  // Auth Routes
  app.post("/api/auth/login", async (req, res) => {
    const { username, password } = req.body;
    try {
      const result = await pool.query(
        "SELECT * FROM utilisateurs WHERE username = $1 AND password = $2",
        [username, password]
      );
      if (result.rows.length > 0) {
        const user = result.rows[0];
        res.json({ success: true, user: { username: user.username, role: user.role } });
      } else {
        res.status(401).json({ success: false, message: "Identifiant ou mot de passe incorrect" });
      }
    } catch (err) {
      console.error("Login error:", err);
      res.status(500).json({ success: false, message: "Erreur serveur" });
    }
  });

  app.post("/api/auth/register/bulk", async (req, res) => {
    const { users } = req.body;
    try {
      await pool.query("BEGIN");
      for (const user of users) {
        const { username, password, role } = user;
        await pool.query(
          "INSERT INTO utilisateurs (username, password, role) VALUES ($1, $2, $3) ON CONFLICT (username) DO NOTHING",
          [username, password, role || 'Technicien']
        );
      }
      await pool.query("COMMIT");
      res.json({ success: true });
    } catch (err) {
      await pool.query("ROLLBACK");
      console.error("Bulk register error:", err);
      res.status(500).json({ success: false, message: "Erreur lors de la création groupée" });
    }
  });

  app.post("/api/auth/register", async (req, res) => {
    const { username, password, role, securityQuestion, securityAnswer } = req.body;
    try {
      await pool.query(
        "INSERT INTO utilisateurs (username, password, role, security_question, security_answer) VALUES ($1, $2, $3, $4, $5)",
        [username, password, role || 'Technicien', securityQuestion, securityAnswer]
      );
      res.json({ success: true });
    } catch (err: any) {
      if (err.code === '23505') {
        res.status(400).json({ success: false, message: "Ce nom d'utilisateur est déjà pris" });
      } else {
        console.error("Register error:", err);
        res.status(500).json({ success: false, message: "Erreur lors de la création du compte" });
      }
    }
  });

  app.post("/api/auth/recovery/question", async (req, res) => {
    const { username } = req.body;
    try {
      const result = await pool.query("SELECT security_question FROM utilisateurs WHERE username = $1", [username]);
      if (result.rows.length > 0) {
        res.json({ success: true, question: result.rows[0].security_question });
      } else {
        res.status(404).json({ success: false, message: "Utilisateur non trouvé" });
      }
    } catch (err) {
      console.error("Recovery question error:", err);
      res.status(500).json({ success: false, message: "Erreur serveur" });
    }
  });

  app.post("/api/auth/recovery/verify", async (req, res) => {
    const { username, answer } = req.body;
    try {
      const result = await pool.query(
        "SELECT * FROM utilisateurs WHERE username = $1 AND security_answer = $2",
        [username, answer]
      );
      if (result.rows.length > 0) {
        res.json({ success: true });
      } else {
        res.status(401).json({ success: false, message: "Réponse incorrecte" });
      }
    } catch (err) {
      console.error("Recovery verify error:", err);
      res.status(500).json({ success: false, message: "Erreur serveur" });
    }
  });

  app.post("/api/auth/recovery/reset", async (req, res) => {
    const { username, password } = req.body;
    try {
      await pool.query(
        "UPDATE utilisateurs SET password = $1 WHERE username = $2",
        [password, username]
      );
      res.json({ success: true });
    } catch (err) {
      console.error("Recovery reset error:", err);
      res.status(500).json({ success: false, message: "Erreur serveur" });
    }
  });

  // User Management Routes
  app.get("/api/users", async (req, res) => {
    try {
      const result = await pool.query("SELECT username, role, created_at as \"createdAt\" FROM utilisateurs ORDER BY created_at DESC");
      res.json(result.rows);
    } catch (err) {
      console.error("Get users error:", err);
      res.status(500).json({ success: false, message: "Erreur serveur" });
    }
  });

  app.delete("/api/users/:username", async (req, res) => {
    const { username } = req.params;
    if (username === 'admin') {
      return res.status(403).json({ success: false, message: "Impossible de supprimer l'administrateur par défaut" });
    }
    try {
      await pool.query("DELETE FROM utilisateurs WHERE username = $1", [username]);
      res.json({ success: true });
    } catch (err) {
      console.error("Delete user error:", err);
      res.status(500).json({ success: false, message: "Erreur serveur" });
    }
  });

  app.patch("/api/users/:username/role", async (req, res) => {
    const { username } = req.params;
    const { role } = req.body;
    if (username === 'admin') {
      return res.status(403).json({ success: false, message: "Impossible de modifier le rôle de l'administrateur par défaut" });
    }
    try {
      await pool.query("UPDATE utilisateurs SET role = $1 WHERE username = $2", [role, username]);
      res.json({ success: true });
    } catch (err) {
      console.error("Update role error:", err);
      res.status(500).json({ success: false, message: "Erreur serveur" });
    }
  });

  // ONT Records Routes
  app.get("/api/ont-data", async (req, res) => {
    try {
      const result = await pool.query("SELECT id, msan, location, sn, version, vendor_id as \"vendorId\", status FROM ont_records");
      res.json({ records: result.rows, lastUpdated: new Date().toLocaleString() });
    } catch (err) {
      console.error("Get ONT data error:", err);
      res.status(500).json({ success: false, message: "Erreur lors de la récupération des données" });
    }
  });

  app.post("/api/ont-data", async (req, res) => {
    const { records } = req.body;
    try {
      await pool.query("BEGIN");
      // For simplicity, we clear and re-insert. In a real app, we'd do upserts.
      await pool.query("DELETE FROM ont_records");
      for (const record of records) {
        await pool.query(
          "INSERT INTO ont_records (id, msan, location, sn, version, vendor_id, status) VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [record.id, record.msan, record.location, record.sn, record.version, record.vendorId, record.status]
        );
      }
      await pool.query("COMMIT");
      res.json({ success: true });
    } catch (err) {
      await pool.query("ROLLBACK");
      console.error("Save ONT data error:", err);
      res.status(500).json({ success: false, message: "Erreur lors de la sauvegarde des données" });
    }
  });

  app.delete("/api/ont-data", async (req, res) => {
    try {
      await pool.query("DELETE FROM ont_records");
      res.json({ success: true });
    } catch (err) {
      console.error("Delete ONT data error:", err);
      res.status(500).json({ success: false, message: "Erreur serveur" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static("dist"));
  }

  // Handle SPA fallback for production
  if (process.env.NODE_ENV === "production") {
    app.get(/.*/, (req, res) => {
      res.sendFile("index.html", { root: "dist" });
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
