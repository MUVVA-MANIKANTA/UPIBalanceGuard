// alertEngine.ts

export interface AlertResult {
  title: string;
  message: string;
}

export function runAIAlerts(
  transactions: any[],
  minBalances: Record<string, number>,
  latestTx: any
): AlertResult[] {
  const alerts: AlertResult[] = [];

  // -------------------------------
  // 💰 MIN BALANCE ALERT
  // -------------------------------
  if (latestTx.type === "debit" && latestTx.account) {
    const bankTxs = transactions.filter(t => t.account === latestTx.account);
    const balance = bankTxs.reduce((bal, t) => {
      return t.type === "credit" ? bal + t.amount : bal - t.amount;
    }, 0);

    const key = `${latestTx.bank}_${latestTx.account}`;
    const minBal = minBalances[key] || 0;

    if (minBal > 0 && balance < minBal) {
      alerts.push({
        title: "⚠️ Low Balance Alert",
        message: `Your ${latestTx.bank} account balance is critically low at ₹${balance}.`,
      });
    }
  }

  // -------------------------------
  // 🚨 ANOMALY ALERT
  // -------------------------------
  const debits = transactions.filter(t => t.type === "debit");
  if (debits.length > 5 && latestTx.type === "debit") {
    const avg = debits.reduce((s, t) => s + t.amount, 0) / debits.length;
    if (latestTx.amount > avg * 3) {
      alerts.push({
        title: "🚨 Unusual Spending Detected",
        message: `₹${latestTx.amount} was just spent (significantly higher than your average).`,
      });
    }
  }

  // -------------------------------
  // 💸 HIGH SPENDING DAY
  // -------------------------------
  const today = new Date().toDateString();
  const todaySpent = transactions
    .filter(t => t.type === "debit" && new Date(t.timestamp).toDateString() === today)
    .reduce((s, t) => s + t.amount, 0);

  if (latestTx.type === "debit" && todaySpent > 10000) {
    alerts.push({
      title: "💸 High Spending Warning",
      message: `You've spent over ₹${todaySpent} today! Keep an eye on your budget.`,
    });
  }

  return alerts;
}
