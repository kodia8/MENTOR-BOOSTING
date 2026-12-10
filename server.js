const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { Pool } = require("pg");
const { ensureMpesaTables, registerMpesaRoutes } = require("./mpesa");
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
 await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfilment_type VARCHAR(20) NOT NULL DEFAULT 'INTERNAL'");
 await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS provider_name VARCHAR(160)");
 await pool.query("ALTER TABLE orders ADD COLUMN IF NOT EXISTS fulfilment_cost NUMERIC(12,2) NOT NULL DEFAULT 0");
 await pool.query("CREATE TABLE IF NOT EXISTS order_payments (id BIGSERIAL PRIMARY KEY, order_id BIGINT NOT NULL REFERENCES orders(id) ON DELETE CASCADE, amount NUMERIC(12,2) NOT NULL CHECK(amount > 0), recorded_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
 await pool.query("CREATE TABLE IF NOT EXISTS business_expenses (id BIGSERIAL PRIMARY KEY, title VARCHAR(160) NOT NULL, category VARCHAR(40) NOT NULL DEFAULT 'Other', amount NUMERIC(12,2) NOT NULL CHECK(amount > 0), recorded_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");

 await pool.query("CREATE TABLE IF NOT EXISTS wallet_transactions (id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), amount NUMERIC(12,2) NOT NULL CHECK(amount <> 0), transaction_type VARCHAR(30) NOT NULL, description VARCHAR(200) NOT NULL, reference VARCHAR(100), recorded_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
 await pool.query("CREATE INDEX IF NOT EXISTS wallet_transactions_user_created_idx ON wallet_transactions(user_id,created_at DESC)");
 await pool.query("CREATE TABLE IF NOT EXISTS withdrawal_requests (id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), amount NUMERIC(12,2) NOT NULL CHECK(amount >= 50), mpesa_phone VARCHAR(20) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'PENDING', admin_note VARCHAR(500), reviewed_by BIGINT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())");
 await pool.query("CREATE INDEX IF NOT EXISTS withdrawal_requests_status_created_idx ON withdrawal_requests(status,created_at DESC)");
 await ensureMpesaTables(pool);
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
registerMpesaRoutes(app, { pool, auth });

app.get("/api/health", async (req,res) => {
 try {
  await pool.query("SELECT 1");
  res.json({ status:"ok", app:"MENTOR", database:"connected" });
 } catch (error) {
  console.error("Health check database failure:", error.message);
  res.status(503).json({ status:"unavailable", app:"MENTOR", database:"disconnected" });
 }
});
app.get("/api/admin/overview", auth("ADMIN"), async (req,res) => {
 try {
  const [customers,orders,pending,support,recent] = await Promise.all([
   pool.query("SELECT COUNT(*)::int AS count FROM users WHERE role='CUSTOMER'"),
   pool.query("SELECT COUNT(*)::int AS count FROM orders"),
   pool.query("SELECT COUNT(*)::int AS count FROM orders WHERE status IN ('PENDING','IN_REVIEW')"),
   pool.query("SELECT COUNT(*)::int AS count FROM support_requests WHERE status <> 'RESOLVED'"),
   pool.query("SELECT o.id,o.service_name,o.status,o.created_at,u.name AS customer_name,u.email AS customer_email FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 8")
  ]);
  res.json({stats:{customers:customers.rows[0].count,orders:orders.rows[0].count,pending:pending.rows[0].count,openSupport:support.rows[0].count},recentOrders:recent.rows});
 } catch(e) { console.error("Admin overview failed:",e.message); res.status(500).json({error:"Could not load the admin dashboard."}); }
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
 const status = req.body.status === undefined ? null : String(req.body.status);
 const notes = String(req.body.notes || "").slice(0,1000);
 const fulfilmentType = req.body.fulfilmentType === undefined ? null : String(req.body.fulfilmentType);
 const providerName = req.body.providerName === undefined ? null : String(req.body.providerName).trim().slice(0,160);
 const fulfilmentCost = req.body.fulfilmentCost === undefined ? null : Number(req.body.fulfilmentCost);
 if (fulfilmentType !== null && !["INTERNAL","EXTERNAL"].includes(fulfilmentType)) return res.status(400).json({error:"Choose MENTOR team or external provider."});
 if (fulfilmentCost !== null && (!Number.isFinite(fulfilmentCost) || fulfilmentCost < 0 || fulfilmentCost > 100000000)) return res.status(400).json({error:"Enter a valid fulfilment cost."});
 if (status !== null && !allowed.includes(status)) return res.status(400).json({ error:"Invalid order status." });
 const result = await pool.query("UPDATE orders SET status=COALESCE($1,status),notes=COALESCE(NULLIF($2,''),notes),fulfilment_type=COALESCE($3,fulfilment_type),provider_name=COALESCE($4,provider_name),fulfilment_cost=COALESCE($5,fulfilment_cost) WHERE id=$6 RETURNING id,status,notes,fulfilment_type,provider_name,fulfilment_cost", [status,notes,fulfilmentType,providerName,fulfilmentCost,req.params.id]);
 if (!result.rowCount) return res.status(404).json({ error:"Order not found." });
 res.json({ order:result.rows[0] });
});


app.get("/api/wallet", auth(), async (req,res) => {
 try {
  const balance = await pool.query("SELECT COALESCE(SUM(amount),0) AS balance FROM wallet_transactions WHERE user_id=$1",[req.user.id]);
  const transactions = await pool.query("SELECT id,amount,transaction_type,description,reference,created_at FROM wallet_transactions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100",[req.user.id]);
  const withdrawals = await pool.query("SELECT id,amount,mpesa_phone,status,admin_note,created_at,updated_at FROM withdrawal_requests WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50",[req.user.id]);
  res.json({balance:Number(balance.rows[0].balance),minimumWithdrawal:50,transactions:transactions.rows,withdrawals:withdrawals.rows});
 } catch(e){console.error(e);res.status(500).json({error:"Could not load wallet."});}
});
app.post("/api/wallet/withdrawals", auth(), async (req,res) => {
 const amount=Number(req.body.amount), phone=String(req.body.phone||"").replace(/[\s-]/g,"");
 const normalPhone=phone.startsWith("+254")?phone.slice(1):phone.startsWith("0")?"254"+phone.slice(1):phone;
 if(!Number.isFinite(amount)||!Number.isInteger(amount)||amount<50||amount>1000000)return res.status(400).json({error:"Minimum withdrawal is KSh 50. Enter a whole-number amount."});
 if(!/^254[17][0-9]{8}$/.test(normalPhone))return res.status(400).json({error:"Enter a valid Kenyan M-Pesa number, for example 07XXXXXXXX."});
 const client=await pool.connect();
 try{
  await client.query("BEGIN");
  await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[req.user.id]);
  const bal=await client.query("SELECT COALESCE(SUM(amount),0) AS balance FROM wallet_transactions WHERE user_id=$1",[req.user.id]);
  if(Number(bal.rows[0].balance)<amount){await client.query("ROLLBACK");return res.status(400).json({error:"Your available wallet balance is too low."});}
  const pending=await client.query("SELECT id FROM withdrawal_requests WHERE user_id=$1 AND status IN ('PENDING','APPROVED') LIMIT 1",[req.user.id]);
  if(pending.rowCount){await client.query("ROLLBACK");return res.status(409).json({error:"You already have a withdrawal being processed."});}
  const saved=await client.query("INSERT INTO withdrawal_requests(user_id,amount,mpesa_phone) VALUES($1,$2,$3) RETURNING id,amount,mpesa_phone,status,created_at",[req.user.id,amount,normalPhone]);
  await client.query("INSERT INTO wallet_transactions(user_id,amount,transaction_type,description,reference) VALUES($1,$2,'WITHDRAWAL_HOLD',$3,$4)",[req.user.id,-amount,"Withdrawal request reserved","WD-"+saved.rows[0].id]);
  await client.query("COMMIT");
  res.status(201).json({withdrawal:saved.rows[0],message:"Withdrawal request submitted for admin review."});
 }catch(e){await client.query("ROLLBACK");console.error(e);res.status(500).json({error:"Could not submit withdrawal request."});}finally{client.release();}
});
app.get("/api/admin/wallet/withdrawals", auth("ADMIN"), async (req,res) => {
 const result=await pool.query("SELECT w.id,w.amount,w.mpesa_phone,w.status,w.admin_note,w.created_at,u.name AS customer_name,u.email AS customer_email FROM withdrawal_requests w JOIN users u ON u.id=w.user_id ORDER BY w.created_at DESC LIMIT 300");
 res.json({withdrawals:result.rows});
});
app.patch("/api/admin/wallet/withdrawals/:id", auth("ADMIN"), async (req,res) => {
 const status=String(req.body.status||""), note=String(req.body.note||"").trim().slice(0,500);
 if(!["APPROVED","PAID","REJECTED"].includes(status))return res.status(400).json({error:"Choose approve, mark paid, or reject."});
 const client=await pool.connect();
 try{
  await client.query("BEGIN");
  const found=await client.query("SELECT * FROM withdrawal_requests WHERE id=$1 FOR UPDATE",[req.params.id]);
  if(!found.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Withdrawal not found."});}
  const w=found.rows[0];
  if(w.status==="PENDING" && status==="PAID"){await client.query("ROLLBACK");return res.status(400).json({error:"Approve the request before marking it paid."});}
  if(w.status!=="PENDING" && !(w.status==="APPROVED" && status==="PAID")){await client.query("ROLLBACK");return res.status(409).json({error:"This withdrawal has already been reviewed."});}
  if(status==="REJECTED"){
   await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[w.user_id]);
   await client.query("INSERT INTO wallet_transactions(user_id,amount,transaction_type,description,reference,recorded_by) VALUES($1,$2,'WITHDRAWAL_RELEASE','Rejected withdrawal refunded',$3,$4)",[w.user_id,w.amount,"WD-"+w.id,req.user.id]);
  }
  const updated=await client.query("UPDATE withdrawal_requests SET status=$1,admin_note=$2,reviewed_by=$3,updated_at=NOW() WHERE id=$4 RETURNING id,status,admin_note,updated_at",[status,note,req.user.id,w.id]);
  await client.query("COMMIT");
  res.json({withdrawal:updated.rows[0],message:status==="PAID"?"Withdrawal marked paid. Complete the M-Pesa transfer separately and retain its receipt.":status==="REJECTED"?"Withdrawal rejected and funds returned to customer wallet.":"Withdrawal approved. Complete the M-Pesa transfer, then mark it paid."});
 }catch(e){await client.query("ROLLBACK");console.error(e);res.status(500).json({error:"Could not update withdrawal."});}finally{client.release();}
});
app.post("/api/admin/wallet/credit", auth("ADMIN"), async (req,res) => {
 const email=String(req.body.email||"").trim().toLowerCase(), amount=Number(req.body.amount), reason=String(req.body.reason||"").trim().slice(0,180);
 if(!email||!Number.isFinite(amount)||amount<=0||amount>1000000||!reason)return res.status(400).json({error:"Enter customer email, positive amount and a reason."});
 const client=await pool.connect();
 try{
  await client.query("BEGIN");
  const user=await client.query("SELECT id FROM users WHERE email=$1 AND role='CUSTOMER' FOR UPDATE",[email]);
  if(!user.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Customer account not found."});}
  const saved=await client.query("INSERT INTO wallet_transactions(user_id,amount,transaction_type,description,recorded_by) VALUES($1,$2,'ADMIN_CREDIT',$3,$4) RETURNING id,amount,description,created_at",[user.rows[0].id,amount,reason,req.user.id]);
  await client.query("COMMIT");res.status(201).json({transaction:saved.rows[0]});
 }catch(e){await client.query("ROLLBACK");console.error(e);res.status(500).json({error:"Could not credit wallet."});}finally{client.release();}
});

app.get("/api/admin/finance", auth("ADMIN"), async (req,res) => {
 try {
  const summary=await pool.query("SELECT COALESCE((SELECT SUM(amount) FROM order_payments),0) AS collected, COALESCE((SELECT SUM(fulfilment_cost) FROM orders),0) AS fulfilment_costs, COALESCE((SELECT SUM(amount) FROM business_expenses),0) AS expenses");
  const orders=await pool.query("SELECT o.id,o.service_name,o.total,o.status,o.fulfilment_type,o.provider_name,o.fulfilment_cost,u.name AS customer_name,COALESCE((SELECT SUM(p.amount) FROM order_payments p WHERE p.order_id=o.id),0) AS paid_amount FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.created_at DESC LIMIT 300");
  const expenses=await pool.query("SELECT id,title,category,amount,created_at FROM business_expenses ORDER BY created_at DESC LIMIT 100");
  const row=summary.rows[0], collected=Number(row.collected), fulfilmentCosts=Number(row.fulfilment_costs), expenseTotal=Number(row.expenses);
  res.json({summary:{collected,fulfilmentCosts,expenses:expenseTotal,profit:collected-fulfilmentCosts-expenseTotal},orders:orders.rows,expenses:expenses.rows});
 }catch(e){console.error(e);res.status(500).json({error:"Could not load finance records."});}
});
app.post("/api/admin/expenses", auth("ADMIN"), async (req,res) => {
 try {
  const title=String(req.body.title||"").trim().slice(0,160), category=String(req.body.category||"Other").trim(), amount=Number(req.body.amount);
  if(title.length<2||!Number.isFinite(amount)||amount<=0||amount>100000000)return res.status(400).json({error:"Enter a description and a valid positive expense amount."});
  if(!["Hosting","Software","Marketing","Operations","Other"].includes(category))return res.status(400).json({error:"Choose a valid expense category."});
  const result=await pool.query("INSERT INTO business_expenses(title,category,amount,recorded_by) VALUES($1,$2,$3,$4) RETURNING id,title,category,amount,created_at",[title,category,amount,req.user.id]);
  res.status(201).json({expense:result.rows[0]});
 }catch(e){console.error(e);res.status(500).json({error:"Could not save expense."});}
});
app.post("/api/admin/orders/:id/payments", auth("ADMIN"), async (req,res) => {
 const amount=Number(req.body.amount);
 if(!Number.isFinite(amount)||amount<=0||amount>100000000)return res.status(400).json({error:"Enter a valid positive payment amount."});
 const client=await pool.connect();
 try{
  await client.query("BEGIN");
  const order=await client.query("SELECT id,total FROM orders WHERE id=$1 FOR UPDATE",[req.params.id]);
  if(!order.rowCount){await client.query("ROLLBACK");return res.status(404).json({error:"Order not found."});}
  const paid=await client.query("SELECT COALESCE(SUM(amount),0) AS amount FROM order_payments WHERE order_id=$1",[req.params.id]);
  if(Number(paid.rows[0].amount)+amount>Number(order.rows[0].total)){await client.query("ROLLBACK");return res.status(400).json({error:"Payment exceeds the remaining order balance."});}
  const saved=await client.query("INSERT INTO order_payments(order_id,amount,recorded_by) VALUES($1,$2,$3) RETURNING id,amount,created_at",[req.params.id,amount,req.user.id]);
  await client.query("COMMIT");res.status(201).json({payment:saved.rows[0]});
 }catch(e){await client.query("ROLLBACK");console.error(e);res.status(500).json({error:"Could not record payment."});}finally{client.release();}
});
app.use("/api", (req,res) => res.status(404).json({ error:"API endpoint not found." }));
app.get("*", (req,res) => res.sendFile(path.join(__dirname,"index.html")));
app.use((err,req,res,next) => { console.error(err); res.status(500).json({ error:"Unexpected server error." }); });
initialise().then(() => app.listen(port, () => console.log("MENTOR running on port " + port))).catch(err => { console.error("Startup failed",err); process.exit(1); });
