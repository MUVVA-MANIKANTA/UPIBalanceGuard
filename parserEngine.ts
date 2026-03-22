// parserEngine.ts (V1 - Production Grade Modular Rules)

export interface ParsedTxn {
  amount: number;
  type: "debit" | "credit";
  bank: string;
  account?: string | null;
  merchant?: string | null;
  reference?: string | null;
  balance?: number | null;
}

type Rule = {
  name: string;
  match: (body: string, sender: string) => boolean;
  parse: (body: string, sender: string) => ParsedTxn | null;
};

// ─────────────────────────────────────────────
// SENSITIVE EXTRACTOR HELPERS 
function extractMerchant(body: string): string | null {
  const match = body.match(/to\s([A-Za-z0-9@.\s]+)/i);
  return match ? match[1].trim() : null;
}

function extractAccount(body: string): string | null {
  const m = body.match(/(?:a\/c|acct|account)[^\d]*(\d{3,6})/i);
  return m ? m[1] : null;
}

function extractReference(body: string): string | null {
  const m = body.match(/(?:ref|utr|txn)[^\d]*(\d{6,})/i);
  return m ? m[1] : null;
}

function extractBalance(body: string): number | null {
  const patterns = [
    /(?:available\s*bal(?:ance)?)[^\d]*(\d[\d,]*\.?\d*)/i,
    /(?:avl\s*bal)[^\d]*(\d[\d,]*\.?\d*)/i,
    /(?:bal(?:ance)?|closing\s*bal)[^\d]*(\d[\d,]*\.?\d*)/i
  ];

  for (const p of patterns) {
    const m = body.match(p);
    if (m) {
      const num = parseFloat(m[1].replace(/,/g, ""));
      if (num < 100000000) return num; // Safe cap for ref numbers
    }
  }
  return null;
}

// ─────────────────────────────────────────────
// 🎰 BANK RULES 🎰

const hdfcRule: Rule = {
  name: "HDFC",
  match: (_, sender) => sender.toLowerCase().includes("hdfc"),
  parse: (body) => {
    const amt = body.match(/Rs\.?\s?([\d,]+\.?\d*)/i);
    if (!amt) return null;

    return {
      amount: parseFloat(amt[1].replace(/,/g, "")),
      type: body.toLowerCase().includes("credited") ? "credit" : "debit",
      bank: "HDFC",
      account: extractAccount(body),
      balance: extractBalance(body),
      reference: extractReference(body)
    };
  }
};

const sbiRule: Rule = {
  name: "SBI",
  match: (_, sender) => sender.toLowerCase().includes("sbi"),
  parse: (body) => {
    const amt = body.match(/(?:INR|Rs\.?)\s?([\d,]+\.?\d*)/i);
    if (!amt) return null;

    return {
      amount: parseFloat(amt[1].replace(/,/g, "")),
      type: body.toLowerCase().includes("credited") ? "credit" : "debit",
      bank: "SBI",
      account: extractAccount(body),
      balance: extractBalance(body),
      reference: extractReference(body)
    };
  }
};

const upiRule: Rule = {
  name: "UPI",
  match: (body) => body.toLowerCase().includes("upi"),
  parse: (body) => {
    const amtMatch = body.match(/(?:₹|rs\.?)\s?([\d,]+\.?\d*)/i);
    if (!amtMatch) return null;

    const amount = parseFloat(amtMatch[1].replace(/,/g, ""));
    const text = body.toLowerCase();

    return {
      amount,
      type: text.includes("received") || text.includes("credited") ? "credit" : "debit",
      bank: "UPI",
      merchant: extractMerchant(body),
      account: extractAccount(body),
      balance: extractBalance(body),
      reference: extractReference(body)
    };
  }
};

const phonepeRule: Rule = {
  name: "PhonePe",
  match: (_, sender) => sender.toLowerCase().includes("phonepe"),
  parse: (body) => {
    const amtMatch = body.match(/(?:₹|rs\.?)\s?([\d,]+\.?\d*)/i);
    if (!amtMatch) return null;

    const amount = parseFloat(amtMatch[1].replace(/,/g, ""));
    const text = body.toLowerCase();

    return {
      amount,
      type: text.includes("received") || text.includes("credited") ? "credit" : "debit",
      bank: "PhonePe",
      merchant: extractMerchant(body),
      reference: extractReference(body)
    };
  }
};

const gpayRule: Rule = {
  name: "GPay",
  match: (_, sender) => sender.toLowerCase().includes("gpay") || sender.toLowerCase().includes("apps.nbu") || _.toLowerCase().includes("google pay"),
  parse: (body) => {
    const amtMatch = body.match(/(?:₹|rs\.?)\s?([\d,]+\.?\d*)/i);
    if (!amtMatch) return null;

    const amount = parseFloat(amtMatch[1].replace(/,/g, ""));
    const text = body.toLowerCase();

    return {
      amount,
      type: text.includes("received") || text.includes("credited") ? "credit" : "debit",
      bank: "GPay",
      merchant: extractMerchant(body),
      reference: extractReference(body)
    };
  }
};

const genericRule: Rule = {
  name: "GENERIC",
  match: () => true,
  parse: (body) => {
    const amtMatch = body.match(/(?:₹|rs\.?|inr)\s?([\d,]+\.?\d*)/i);
    if (!amtMatch) return null;

    const amount = parseFloat(amtMatch[1].replace(/,/g, ""));
    const text = body.toLowerCase();

    let type: "debit" | "credit" | null = null;
    
    // Prioritized triggers from previous fixes
    if (/(refund|reversed|reverse|cashback)/i.test(text)) {
      type = "credit";
    } else if (/(debited|spent|sent|paid|\bdr\b)/i.test(text)) {
      type = "debit";
    } else if (/(credited|received|\bcr\b)/i.test(text)) {
      type = "credit";
    }

    if (!type) {
      return null; // Reject if action cannot be safely deduced 
    }

    return {
      amount,
      type,
      bank: "Unknown",
      account: extractAccount(body),
      balance: extractBalance(body),
      reference: extractReference(body),
      merchant: extractMerchant(body)
    };
  }
};

// ─────────────────────────────────────────────
// 🧠 MASTER ENGINE CONTROLLER 🧠

const RULES: Rule[] = [
  hdfcRule,
  sbiRule,
  phonepeRule,
  gpayRule,
  upiRule,
  genericRule
];

export function parseWithEngine(body: string, sender: string): ParsedTxn | null {
  for (const rule of RULES) {
    if (rule.match(body, sender)) {
      const result = rule.parse(body, sender);
      if (result) return result;
    }
  }
  return null;
}
