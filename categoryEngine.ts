export function detectCategory(merchant: string | null): string {
  if (!merchant) return "Transfer";
  const m = merchant.toLowerCase();

  if (m.includes("swiggy") || m.includes("zomato")) return "Food";
  if (m.includes("uber") || m.includes("ola")) return "Transport";
  if (m.includes("amazon") || m.includes("flipkart") || m.includes("myntra")) return "Shopping";
  if (m.includes("irctc")) return "Travel";

  return "Transfer";
}
