// smsParser.ts (V6 - Production Grade)

export interface SMSParseResult {
  amount: number;
  type: "debit" | "credit";
  balance?: number | null;
  bank: string;
  account?: string | null;
  merchant?: string | null;
  upiApp?: string | null;
  category?: string;
  reference?: string | null;
}

// ─────────────────────────────────────────────
// HASH (used in your main app)
export function smsHash(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  return hash.toString();
}

// ─────────────────────────────────────────────
// BANK DETECTION
function detectBank(sender: string, body: string): string {
  const s = (sender + " " + body).toLowerCase();

  if (s.includes("sbi") || s.includes("state bank")) return "SBI";
  if (s.includes("hdfc")) return "HDFC";
  if (s.includes("icici")) return "ICICI";
  if (s.includes("axis")) return "AXIS";
  if (s.includes("kotak")) return "KOTAK";
  if (s.includes("pnb") || s.includes("punjab national")) return "PNB";
  if (s.includes("yes bank") || s.includes("yesb")) return "YES BANK";
  if (s.includes("union bank") || s.includes("unionb") || s.includes("ubi")) return "Union Bank";
  if (s.includes("canara")) return "Canara Bank";
  if (s.includes("bob") || s.includes("bank of baroda") || s.includes("baroda")) return "Bank of Baroda";
  if (s.includes("idfc")) return "IDFC FIRST";
  if (s.includes("indusind")) return "IndusInd Bank";
  if (s.includes("federal")) return "Federal Bank";
  if (s.includes("rbl")) return "RBL Bank";
  if (s.includes("uco")) return "UCO Bank";
  if (s.includes("indian bank")) return "Indian Bank";
  if (s.includes("idbi")) return "IDBI Bank";

  return "Bank";
}

// ─────────────────────────────────────────────
// UPI APP DETECTION
function detectUPI(sender: string): string | null {
  const s = sender.toLowerCase();

  if (s.includes("gpay")) return "Google Pay";
  if (s.includes("phonepe")) return "PhonePe";
  if (s.includes("paytm")) return "Paytm";

  return null;
}

// ─────────────────────────────────────────────
// AMOUNT EXTRACTION
function extractAmount(text: string): number | null {
  const patterns = [
    /(?:rs\.?:?|inr|₹)\s?([\d,]+\.?\d*)/i,
    /(?:debited|credited|sent|received|paid)\s+(?:for\s+)?(?:rs\.?:?|inr|₹)?\s?([\d,]+\.?\d*)/i,
    /([\d,]+\.?\d*)\s?(?:rs\.?:?|inr|₹)/i,
    /txn of\s?(?:rs\.?:?|inr|₹)?\s?([\d,]+\.?\d*)/i,
    /([\d,]+\.?\d*)\s*(?:debited|credited|received|paid|spent)/i,
    /sent\s?(?:rs\.?:?|inr)?\s?([\d,]+)/i,
  ];

  for (const p of patterns) {
    const m = text.match(p);
    if (m && m[1]) {
      const amt = parseFloat(m[1].replace(/,/g, ""));
      if (amt > 0 && amt < 10000000) return amt;
    }
  }

  return null;
}

// ─────────────────────────────────────────────
// TYPE DETECTION
function detectType(text: string): "debit" | "credit" | null {
  const t = text.toLowerCase();

  // 🚨 1. Top Precedence: Positive Credits (Refunds, Reversals, Cashback)
  // These must take absolute precedence because they usually contain original debit wording
  if (/(refund|reversed|reverse|cashback|reversal)/i.test(t)) {
    return "credit";
  }

  // 🔴 2. Standard Debits
  if (/(debited|spent|sent|paid|withdrawn|dr\b|purchase|transfer to)/i.test(t)) {
    return "debit";
  }

  // 🟢 3. Standard Credits
  if (/(credited|received|deposit|cr\b|transfer from)/i.test(t)) {
    return "credit";
  }

  // 🔥 UPI SMART DETECTION
  if (t.includes("upi")) {
    if (t.includes(" to ")) return "debit";
    if (t.includes(" from ")) return "credit";
    return "debit";
  }

  return null;
}

// ─────────────────────────────────────────────
// BALANCE EXTRACTION (CRITICAL FIX)
function extractBalance(text: string): number | null {

  const patterns = [
    /(?:available\s*bal(?:ance)?)[^\d]*(\d[\d,]*\.?\d*)/i,
    /(?:avl\s*bal)[^\d]*(\d[\d,]*\.?\d*)/i,
    /(?:bal(?:ance)?)[^\d]*(\d[\d,]*\.?\d*)/i,
    /(?:closing\s*bal)[^\d]*(\d[\d,]*\.?\d*)/i
  ];

  for (const p of patterns) {
    const m = text.match(p);
    if (m) {
      const num = parseFloat(m[1].replace(/,/g, ""));

      // 🚫 Reject reference numbers (too large)
      if (num < 100000000) return num;
    }
  }

  return null;
}

// ─────────────────────────────────────────────
// ACCOUNT NUMBER
function extractAccount(text: string): string | null {
  const m = text.match(/(?:a\/c|acct|account)[^\d]*(\d{3,6})/i);
  return m ? m[1] : null;
}

// ─────────────────────────────────────────────
// REFERENCE NUMBER
function extractReference(text: string): string | null {
  const m = text.match(/(?:ref|utr|txn)[^\d]*(\d{6,})/i);
  return m ? m[1] : null;
}

// ─────────────────────────────────────────────
// MERCHANT DETECTION
function extractMerchant(text: string): string | null {
  // 1. Match "paid to Name", "sent to Name", "spent at Name"
  const p1 = text.match(/(?:paid to|sent to|transfer to|spent at)\s+([A-Za-z0-9]+(?:\s+[A-Za-z0-9]+)?)/i);
  if (p1) return p1[1].trim();

  // 2. Generic "to Name" or "at Name" (Match up to 2 words max to clean up trailing descriptions)
  const m = text.match(/(?:to|at)\s+([A-Za-z0-9]+(?:\s+[A-Za-z0-9]+)?)/i);
  if (m) {
     const clean = m[1].trim();
     if (!clean.includes("Mob Bk") && !clean.includes("Bank") && !clean.includes("Avl")) {
         return clean;
     }
  }

  return null;
}

// ─────────────────────────────────────────────
// CATEGORY
function detectCategory(merchant: string | null): string {
  if (!merchant) return "Transfer";

  const m = merchant.toLowerCase();

  if (m.includes("swiggy") || m.includes("zomato"))
    return "Food";

  if (m.includes("uber") || m.includes("ola"))
    return "Transport";

  if (m.includes("amazon") || m.includes("flipkart"))
    return "Shopping";

  return "Transfer";
}

// ─────────────────────────────────────────────
// MAIN PARSER
export function parseSMS(body: string, sender: string): SMSParseResult | null {

  const amount = extractAmount(body);
  const type = detectType(body);

  if (!amount) return null;

  // 🔥 FORCE TYPE FALLBACK
  let finalType = type;

  if (!finalType) {
    const t = body.toLowerCase();

    if (t.includes("sent") || t.includes("paid") || t.includes("to "))
      finalType = "debit";
    else if (t.includes("received") || t.includes("from "))
      finalType = "credit";
    else
      return null; // Reject message if neither debit nor credit type can be securely identified
  }

  const bank = detectBank(sender, body);
  const balance = extractBalance(body);
  const account = extractAccount(body);
  const reference = extractReference(body);
  const merchant = extractMerchant(body);
  const upiApp = detectUPI(sender);
  const category = detectCategory(merchant);

  return {
    amount,
    type: finalType!,
    balance,
    bank,
    account,
    merchant,
    upiApp,
    category,
    reference
  };
}

// ─────────────────────────────────────────────
// MULTI PARSER (for mini statements)
export function parseSMSMulti(body: string, sender: string): SMSParseResult[] {

  const lines = body.split(/(?:\r?\n|\|)/);
  const results: SMSParseResult[] = [];

  for (const line of lines) {
    if (!line.trim()) continue;
    const parsed = parseSMS(line.trim(), sender);
    if (parsed) results.push(parsed);
  }

  return results;
}
