export function detectMerchant(text: string): string | null {
  const merchants = [
    "amazon", "flipkart", "swiggy", "zomato", "uber", "ola",
    "irctc", "bigbasket", "myntra", "ajio"
  ];
  const lower = text.toLowerCase();
  for (const m of merchants) {
    if (lower.includes(m)) {
      return m.charAt(0).toUpperCase() + m.slice(1);
    }
  }
  const upiMatch = text.match(/to\s+([A-Za-z0-9 .]+)/i);
  if (upiMatch) return upiMatch[1].trim();
  return null;
}
