export function buildRunningBalance(txns: any[]) {
  const accounts: Record<string, any> = {};

  txns.sort((a,b)=>a.timestamp-b.timestamp);

  for (const t of txns) {
    const key = (t.bank || "Unknown") + "_" + (t.account || "XXXX");

    if (!accounts[key]) {
      accounts[key] = {
        balance: t.balance || 0
      };
    }

    if (t.balance != null) {
      accounts[key].balance = t.balance;
    } else {
      if (t.type === "debit")
        accounts[key].balance -= t.amount;

      if (t.type === "credit")
        accounts[key].balance += t.amount;

      t.balance = accounts[key].balance;
    }
  }

  return txns;
}
