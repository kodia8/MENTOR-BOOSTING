const rateLimit = require("express-rate-limit");
const SANDBOX_URL = "https://sandbox.safaricom.co.ke";

function normalisePhone(value) {
  const phone = String(value || "").replace(/[\s-]/g, "");
  const normalized = phone.startsWith("+254") ? phone.slice(1) : phone.startsWith("0") ? "254" + phone.slice(1) : phone;
  return /^254[17][0-9]{8}$/.test(normalized) ? normalized : null;
}

function timestampEAT() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Nairobi", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date());
  const p = Object.fromEntries(parts.filter(x => x.type !== "literal").map(x => [x.type, x.value]));
  return p.year + p.month + p.day + p.hour + p.minute + p.second;
}

function config() {
  const required = ["MPESA_CONSUMER_KEY", "MPESA_CONSUMER_SECRET", "MPESA_SHORTCODE", "MPESA_PASSKEY", "MPESA_CALLBACK_URL"];
  if (required.some(key => !process.env[key])) throw new Error("M-PESA sandbox configuration is incomplete.");
  if ((process.env.MPESA_ENVIRONMENT || "sandbox").toLowerCase() !== "sandbox") throw new Error("Only M-PESA Sandbox is enabled in this integration stage.");
  let callback;
  try { callback = new URL(process.env.MPESA_CALLBACK_URL); } catch {}
  if (!callback || callback.protocol !== "https:") throw new Error("MPESA_CALLBACK_URL must be a public HTTPS URL.");
  return {
    consumerKey: process.env.MPESA_CONSUMER_KEY, consumerSecret: process.env.MPESA_CONSUMER_SECRET,
    shortcode: process.env.MPESA_SHORTCODE, passkey: process.env.MPESA_PASSKEY, callbackUrl: callback.toString()
  };
}

async function readSafaricomResponse(response) {
  const raw = await response.text();
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; }
  catch { body = { responseText: raw.slice(0, 300) }; }
  if (!response.ok) {
    const error = new Error(body.errorMessage || body.error_description || body.responseText || "Safaricom request failed.");
    error.httpStatus = response.status;
    error.safaricomCode = body.errorCode || body.code || null;
    throw error;
  }
  return body;
}

async function accessToken(cfg) {
  const credentials = Buffer.from(cfg.consumerKey + ":" + cfg.consumerSecret).toString("base64");
  const response = await fetch(SANDBOX_URL + "/oauth/v1/generate?grant_type=client_credentials", {
    headers: { Authorization: "Basic " + credentials }, signal: AbortSignal.timeout(15000)
  });
  const data = await readSafaricomResponse(response);
  if (!data.access_token) throw new Error("Safaricom did not return an access token.");
  return data.access_token;
}

async function stkQuery(cfg, token, checkoutRequestId) {
  const timestamp = timestampEAT();
  const password = Buffer.from(cfg.shortcode + cfg.passkey + timestamp).toString("base64");
  const response = await fetch(SANDBOX_URL + "/mpesa/stkpushquery/v1/query", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ BusinessShortCode: cfg.shortcode, Password: password, Timestamp: timestamp, CheckoutRequestID: checkoutRequestId }),
    signal: AbortSignal.timeout(15000)
  });
  return readSafaricomResponse(response);
}

async function ensureMpesaTables(pool) {
  await pool.query("CREATE TABLE IF NOT EXISTS mpesa_payments (id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), amount NUMERIC(12,2) NOT NULL CHECK (amount > 0), phone VARCHAR(20) NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'PENDING', merchant_request_id VARCHAR(120), checkout_request_id VARCHAR(160) UNIQUE, mpesa_receipt_number VARCHAR(40) UNIQUE, result_code VARCHAR(30), result_description VARCHAR(300), callback_payload JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), credited_at TIMESTAMPTZ)");
  await pool.query("CREATE INDEX IF NOT EXISTS mpesa_payments_user_created_idx ON mpesa_payments(user_id,created_at DESC)");
}

function registerMpesaRoutes(app, { pool, auth }) {
  app.use("/api/wallet/deposits", rateLimit({ windowMs: 15 * 60 * 1000, limit: 8 }));

  app.post("/api/wallet/deposits", auth(), async (req, res) => {
    let paymentId;
    let stage = "configuration";
    try {
      const cfg = config();
      const amount = Number(req.body.amount);
      const phone = normalisePhone(req.body.phone);
      if (!Number.isInteger(amount) || amount < 1 || amount > 150000) return res.status(400).json({ error: "Enter a whole-number deposit amount between KSh 1 and KSh 150,000." });
      if (!phone) return res.status(400).json({ error: "Enter a valid Kenyan M-Pesa number, for example 07XXXXXXXX." });

      const saved = await pool.query("INSERT INTO mpesa_payments(user_id,amount,phone) VALUES($1,$2,$3) RETURNING id", [req.user.id, amount, phone]);
      paymentId = saved.rows[0].id;
      stage = "OAuth token";
      const token = await accessToken(cfg);
      stage = "STK Push";
      const timestamp = timestampEAT();
      const password = Buffer.from(cfg.shortcode + cfg.passkey + timestamp).toString("base64");
      const response = await fetch(SANDBOX_URL + "/mpesa/stkpush/v1/processrequest", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({
          BusinessShortCode: cfg.shortcode, Password: password, Timestamp: timestamp,
          TransactionType: "CustomerPayBillOnline", Amount: amount, PartyA: phone,
          PartyB: cfg.shortcode, PhoneNumber: phone, CallBackURL: cfg.callbackUrl,
          AccountReference: "MENTOR", TransactionDesc: "MENTOR wallet deposit"
        }),
        signal: AbortSignal.timeout(20000)
      });
      const data = await readSafaricomResponse(response);
      if (String(data.ResponseCode) !== "0" || !data.CheckoutRequestID) {
        await pool.query("UPDATE mpesa_payments SET status='FAILED',result_description=$1,updated_at=NOW() WHERE id=$2", [String(data.ResponseDescription || data.errorMessage || "Safaricom did not accept the STK request.").slice(0,300), paymentId]);
        return res.status(502).json({ error: "Safaricom did not accept the payment request. Please try again." });
      }
      await pool.query("UPDATE mpesa_payments SET merchant_request_id=$1,checkout_request_id=$2,result_description=$3,updated_at=NOW() WHERE id=$4", [data.MerchantRequestID || null, data.CheckoutRequestID, data.CustomerMessage || "STK Push sent.", paymentId]);
      return res.status(202).json({ paymentId, status: "PENDING", message: data.CustomerMessage || "Check your phone and complete the M-Pesa prompt. Your wallet will update after Safaricom confirms payment." });
    } catch (error) {
      if (paymentId) await pool.query("UPDATE mpesa_payments SET status='FAILED',result_description=$1,updated_at=NOW() WHERE id=$2 AND status='PENDING'", ["Payment request could not be started.", paymentId]).catch(() => {});
      console.error("M-PESA request diagnostic:", {
        stage,
        httpStatus: error.httpStatus || null,
        safaricomCode: error.safaricomCode || null,
        errorName: error.name || "Error",
        message: String(error.message || "Unknown error").slice(0, 300)
      });
      const safeConfigError = error.message.includes("configuration") || error.message.includes("Sandbox") || error.message.includes("HTTPS");
      return res.status(503).json({ error: safeConfigError ? error.message : "M-Pesa is temporarily unavailable. Please try again later." });
    }
  });

  app.get("/api/wallet/deposits/:id", auth(), async (req, res) => {
    try {
      const result = await pool.query("SELECT id,amount,status,mpesa_receipt_number,result_description,created_at,credited_at FROM mpesa_payments WHERE id=$1 AND user_id=$2", [req.params.id, req.user.id]);
      if (!result.rowCount) return res.status(404).json({ error: "Deposit not found." });
      res.json({ payment: result.rows[0] });
    } catch (error) {
      console.error("M-PESA deposit lookup failed:", error.message);
      res.status(500).json({ error: "Could not check deposit status." });
    }
  });

  app.post("/api/mpesa/callback", async (req, res) => {
    // Callback data is not trusted by itself. Match its checkout ID and independently query Daraja.
    try {
      const callback = req.body && req.body.Body && req.body.Body.stkCallback;
      if (!callback || !callback.CheckoutRequestID) return res.status(200).json({ ResultCode: 0, ResultDesc: "Callback received." });
      const checkoutId = String(callback.CheckoutRequestID);
      const paymentResult = await pool.query("SELECT id,status FROM mpesa_payments WHERE checkout_request_id=$1", [checkoutId]);
      if (!paymentResult.rowCount || paymentResult.rows[0].status !== "PENDING") return res.status(200).json({ ResultCode: 0, ResultDesc: "Callback acknowledged." });

      await pool.query("UPDATE mpesa_payments SET callback_payload=$1,updated_at=NOW() WHERE checkout_request_id=$2", [JSON.stringify(req.body).slice(0,10000), checkoutId]);
      if (Number(callback.ResultCode) !== 0) {
        await pool.query("UPDATE mpesa_payments SET status='FAILED',result_code=$1,result_description=$2,updated_at=NOW() WHERE checkout_request_id=$3 AND status='PENDING'", [String(callback.ResultCode), String(callback.ResultDesc || "Payment was not completed.").slice(0,300), checkoutId]);
        return res.status(200).json({ ResultCode: 0, ResultDesc: "Callback processed." });
      }

      const cfg = config();
      const token = await accessToken(cfg);
      const verified = await stkQuery(cfg, token, checkoutId);
      if (String(verified.ResponseCode) !== "0" || verified.ResultCode === undefined) {
        console.error("M-PESA STK query is awaiting a final result.");
        return res.status(200).json({ ResultCode: 0, ResultDesc: "Callback received; verification is pending." });
      }
      if (String(verified.ResultCode) !== "0") {
        await pool.query("UPDATE mpesa_payments SET status='FAILED',result_code=$1,result_description=$2,updated_at=NOW() WHERE checkout_request_id=$3 AND status='PENDING'", [String(verified.ResultCode), String(verified.ResultDesc || "Safaricom verification did not confirm payment.").slice(0,300), checkoutId]);
        return res.status(200).json({ ResultCode: 0, ResultDesc: "Payment not confirmed." });
      }

      const metadata = callback.CallbackMetadata && callback.CallbackMetadata.Item ? callback.CallbackMetadata.Item : [];
      const getMeta = name => { const item = metadata.find(x => x.Name === name); return item ? item.Value : null; };
      const receipt = String(getMeta("MpesaReceiptNumber") || "");
      const paidAmount = Number(getMeta("Amount"));
      if (!receipt || !Number.isFinite(paidAmount)) return res.status(200).json({ ResultCode: 0, ResultDesc: "Payment details are awaiting confirmation." });

      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const locked = await client.query("SELECT id,user_id,amount,status FROM mpesa_payments WHERE checkout_request_id=$1 FOR UPDATE", [checkoutId]);
        if (locked.rowCount && locked.rows[0].status === "PENDING") {
          const payment = locked.rows[0];
          if (Number(payment.amount) !== paidAmount) {
            await client.query("UPDATE mpesa_payments SET status='FAILED',result_code='AMOUNT_MISMATCH',result_description='Confirmed amount did not match the requested amount.',updated_at=NOW() WHERE id=$1", [payment.id]);
          } else {
            await client.query("INSERT INTO wallet_transactions(user_id,amount,transaction_type,description,reference) VALUES($1,$2,'MPESA_DEPOSIT','M-Pesa wallet deposit',$3)", [payment.user_id, paidAmount, "MPESA-" + receipt]);
            await client.query("UPDATE mpesa_payments SET status='SUCCESS',mpesa_receipt_number=$1,result_code='0',result_description='Payment verified by Safaricom.',credited_at=NOW(),updated_at=NOW() WHERE id=$2", [receipt, payment.id]);
          }
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally { client.release(); }
      return res.status(200).json({ ResultCode: 0, ResultDesc: "Callback processed." });
    } catch (error) {
      console.error("M-PESA callback processing failed:", error.message);
      return res.status(200).json({ ResultCode: 0, ResultDesc: "Callback received." });
    }
  });
}

module.exports = { ensureMpesaTables, registerMpesaRoutes };
