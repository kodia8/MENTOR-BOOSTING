const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const path = require("path");

const app = express();
app.disable("x-powered-by");
// Render terminates TLS at its proxy; trust one proxy hop for secure rate-limit IP handling.
app.set("trust proxy", 1);
const port = process.env.PORT || 10000;
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
 console.error("JWT_SECRET must be configured with at least 32 characters.");
 process.exit(1);
}
const pool = new Pool({
 connectionString: process.env.DATABASE_URL,
 ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false,
 max: 10,
 idleTimeoutMillis: 30000,
 connectionTimeoutMillis: 10000
});
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "20kb" }));
app.use("/api/auth", rateLimit({ windowMs: 15 * 60 * 1000, limit: 30 }));
app.use("/api/orders", rateLimit({ windowMs: 15 * 60 * 1000, limit: 40 }));
// Serve only the application page; never expose server source or environment files.

const services = [
 { id:"ig-audit", platform:"Instagram", name:"Instagram profile audit", description:"Review profile clarity, bio, links and content presentation.", rate:500, min:1, max:1, unit:"audit", eta:"1–2 business days" },
 { id:"ig-plan", platform:"Instagram", name:"Instagram content plan", description:"A practical content calendar and post ideas for your audience.", rate:1500, min:1, max:5, unit:"plan", eta:"2–3 business days" },
 { id:"tt-audit", platform:"TikTok", name:"TikTok content audit", description:"Review content themes, presentation and audience fit.", rate:700, min:1, max:1, unit:"audit", eta:"1–2 business days" },
 { id:"yt-plan", platform:"YouTube", name:"YouTube channel optimisation plan", description:"Channel positioning, metadata and content recommendations.", rate:2000, min:1, max:5, unit:"plan", eta:"2–4 business days" },
 { id:"fb-plan", platform:"Facebook", name:"Facebook page improvement plan", description:"Page setup, content direction and audience engagement guidance.", rate:1200, min:1, max:5, unit:"plan", eta:"2–3 business days" },
 { id:"x-plan", platform:"X", name:"X content strategy", description:"Post themes, profile positioning and publishing recommendations.", rate:1000, min:1, max:5, unit:"plan", eta:"2–3 business days" },
 { id:"creative", platform:"All platforms", name:"Social media creative design", description:"Branded post artwork prepared for your selected platform.", rate:800, min:1, max:20, unit:"design", eta:"2–3 business days" },
 { id:"content-calendar", platform:"All platforms", name:"Monthly content calendar", description:"A structured month of content themes, post ideas and suggested publishing dates.", rate:3500, min:1, max:3, unit:"calendar", eta:"3–5 business days" },
 { id:"brand-kit", platform:"All platforms", name:"Social media brand starter kit", description:"A starter set of brand colours, profile presentation guidance and reusable post templates.", rate:5000, min:1, max:2, unit:"kit", eta:"4–6 business days" },
 { id:"social-strategy", platform:"All platforms", name:"Social media growth strategy", description:"Audience research, channel priorities, content pillars and a practical action plan.", rate:4500, min:1, max:2, unit:"strategy", eta:"3–5 business days" },
 { id:"campaign-setup", platform:"All platforms", name:"Advertising campaign setup consultation", description:"Guidance on campaign objectives, audience selection, creative and tracking. Advertising spend is not included.", rate:3000, min:1, max:3, unit:"consultation", eta:"2–4 business days" },
 { id:"monthly-report", platform:"All platforms", name:"Social media performance report", description:"A clear report based on analytics supplied by the customer, with practical recommendations.", rate:1800, min:1, max:4, unit:"report", eta:"2–3 business days" }
];

async function initialise() {
 await pool.query(`
 CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY, name VARCHAR(100) NOT NULL, email VARCHAR(180) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, role VARCHAR(20) NOT NULL DEFAULT 'CUSTOMER',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE TABLE IF NOT EXISTS support_requests (
  id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id),
  subject VARCHAR(160) NOT NULL, message TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'OPEN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE TABLE IF NOT EXISTS orders (
  id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id),
  service_id VARCHAR(60) NOT NULL, service_name VARCHAR(180) NOT NULL,
  target_url TEXT NOT NULL, quantity INTEGER NOT NULL CHECK(quantity > 0),
  unit_price NUMERIC(12,2) NOT NULL, total NUMERIC(12,2) NOT NULL,
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING',
  notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );`);
 if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
  const email = process.env.ADMIN_EMAIL.toLowerCase();
  const found = await pool.query("SELECT id FROM users WHERE email=$1", [email]);
  if (!found.rowCount) {
   const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
   await pool.query("INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'ADMIN')", ["MENTOR Administrator", email, hash]);
   console.log("Initial administrator account created.");
  }
 }
}
function auth(requiredRole) {
 return async (req,res,next) => {
  try {
   const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
   if (!token) return res.status(401).json({ error:"Please sign in to continue." });
   const payload = jwt.verify(token, process.env.JWT_SECRET);
   const result = await pool.query("SELECT id,name,email,role FROM users WHERE id=$1", [payload.id]);
   if (!result.rowCount) return res.status(401).json({ error:"Account not found." });
   req.user = result.rows[0];
   if (requiredRole && req.user.role !== requiredRole) return res.status(403).json({ error:"Administrator access required." });
   next();
  } catch { return res.status(401).json({ error:"Your session has expired. Please sign in again." }); }
 };
}
app.get("/api/health", async (req,res) => {
 try {
  await pool.query("SELECT 1");
  res.json({ status:"ok", app:"MENTOR", database:"connected" });
 } catch (error) {
  console.error("Health check database failure:", error.message);
  res.status(503).json({ status:"unavailable", app:"MENTOR", database:"disconnected" });
 }
});
app.get("/api/services", (req,res) => res.json({ services }));
app.post("/api/auth/register", async (req,res) => {
 try {
  const name = String(req.body.name || "").trim();
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  if (name.length < 2 || name.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 10)
   return res.status(400).json({ error:"Enter your name, a valid email and a password of at least 10 characters." });
  const hash = await bcrypt.hash(password, 12);
  const result = await pool.query("INSERT INTO users(name,email,password_hash) VALUES($1,$2,$3) RETURNING id,name,email,role", [name,email,hash]);
  const user = result.rows[0];
  const token = jwt.sign({ id:user.id }, process.env.JWT_SECRET, { expiresIn:"7d" });
  res.status(201).json({ token,user });
 } catch (e) {
  if (e.code === "23505") return res.status(409).json({ error:"An account with this email already exists." });
  console.error(e); res.status(500).json({ error:"Could not create your account." });
 }
});
app.post("/api/auth/login", async (req,res) => {
 try {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const result = await pool.query("SELECT id,name,email,password_hash,role FROM users WHERE email=$1", [email]);
  if (!result.rowCount || !(await bcrypt.compare(password,result.rows[0].password_hash))) return res.status(401).json({ error:"Email or password is incorrect." });
  const user = result.rows[0]; delete user.password_hash;
  const token = jwt.sign({ id:user.id }, process.env.JWT_SECRET, { expiresIn:"7d" });
  res.json({ token,user });
 } catch (e) { console.error(e); res.status(500).json({ error:"Sign in is temporarily unavailable." }); }
});
app.get("/api/me", auth(), (req,res) => res.json({ user:req.user }));
app.post("/api/support", auth(), async (req,res) => {
 try {
  const subject = String(req.body.subject || "").trim().slice(0,160);
  const message = String(req.body.message || "").trim().slice(0,3000);
  if (subject.length < 4 || message.length < 10) return res.status(400).json({ error:"Enter a subject and a message of at least 10 characters." });
  const result = await pool.query("INSERT INTO support_requests(user_id,subject,message) VALUES($1,$2,$3) RETURNING id,subject,status,created_at", [req.user.id,subject,message]);
  res.status(201).json({ ticket:result.rows[0], message:"Your support request has been received." });
 } catch (e) { console.error(e); res.status(500).json({ error:"Could not submit your support request." }); }
});
app.get("/api/support", auth(), async (req,res) => {
 const result = await pool.query("SELECT id,subject,message,status,created_at FROM support_requests WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50", [req.user.id]);
 res.json({ tickets:result.rows });
});
app.get("/api/admin/support", auth("ADMIN"), async (req,res) => {
 const result = await pool.query("SELECT s.id,s.subject,s.message,s.status,s.created_at,u.name AS customer_name,u.email AS customer_email FROM support_requests s JOIN users u ON u.id=s.user_id ORDER BY s.created_at DESC LIMIT 200");
 res.json({ tickets:result.rows });
});
app.patch("/api/admin/support/:id", auth("ADMIN"), async (req,res) => {
 const status = String(req.body.status || "");
 if (!["OPEN","IN_PROGRESS","RESOLVED"].includes(status)) return res.status(400).json({ error:"Invalid ticket status." });
 const result = await pool.query("UPDATE support_requests SET status=$1 WHERE id=$2 RETURNING id,status", [status,req.params.id]);
 if (!result.rowCount) return res.status(404).json({ error:"Support request not found." });
 res.json({ ticket:result.rows[0] });
});
app.get("/api/orders", auth(), async (req,res) => {
 const result = await pool.query("SELECT id,service_name,target_url,quantity,unit_price,total,status,notes,created_at FROM orders WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100", [req.user.id]);
 res.json({ orders:result.rows });
});
app.post("/api/orders", auth(), async (req,res) => {
 try {
  const service = services.find(s => s.id === req.body.serviceId);
  const quantity = Number(req.body.quantity);
  const target = String(req.body.targetUrl || "").trim();
  const brief = String(req.body.brief || "").trim().slice(0,1000);
  if (!service) return res.status(400).json({ error:"Select a valid service." });
  if (!Number.isInteger(quantity) || quantity < service.min || quantity > service.max) return res.status(400).json({ error:"Quantity is outside the allowed range." });
  let parsed; try { parsed = new URL(target); } catch {}
  if (!parsed || !["http:","https:"].includes(parsed.protocol)) return res.status(400).json({ error:"Enter a valid http or https URL." });
  const total = service.rate * quantity;
  const result = await pool.query(
   "INSERT INTO orders(user_id,service_id,service_name,target_url,quantity,unit_price,total,notes) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,service_name,target_url,quantity,unit_price,total,status,created_at",
   [req.user.id,service.id,service.name,target,quantity,service.rate,total,brief]);
  res.status(201).json({ order:result.rows[0], message:"Your request has been received. Our team will review it." });
 } catch (e) { console.error(e); res.status(500).json({ error:"Could not save your order." }); }
});
app.get("/api/admin/orders", auth("ADMIN"), async (req,res) => {
 const result = await pool.query("SELECT o.*,u.name AS customer_name,u.email AS customer_email FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 300");
 res.json({ orders:result.rows });
});
app.patch("/api/admin/orders/:id", auth("ADMIN"), async (req,res) => {
 const allowed = ["PENDING","IN_REVIEW","IN_PROGRESS","COMPLETED","CANCELLED"];
 const status = String(req.body.status || "");
 const notes = String(req.body.notes || "").slice(0,1000);
 if (!allowed.includes(status)) return res.status(400).json({ error:"Invalid order status." });
 const result = await pool.query("UPDATE orders SET status=$1,notes=COALESCE(NULLIF($2,''),notes) WHERE id=$3 RETURNING id,status,notes", [status,notes,req.params.id]);
 if (!result.rowCount) return res.status(404).json({ error:"Order not found." });
 res.json({ order:result.rows[0] });
});
app.use("/api", (req,res) => res.status(404).json({ error:"API endpoint not found." }));
app.get("*", (req,res) => res.sendFile(path.join(__dirname,"index.html")));
app.use((err,req,res,next) => { console.error(err); res.status(500).json({ error:"Unexpected server error." }); });
initialise().then(() => app.listen(port, () => console.log("MENTOR running on port " + port))).catch(err => { console.error("Startup failed",err); process.exit(1); });
