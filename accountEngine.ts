export function buildAccounts(transactions: any[]) {
  const accounts: Record<string, any> = {};
  const lastAccountForBank: Record<string, string> = {};

  // transactions should be passed oldest->newest
  for (const txn of transactions) {
    let acc = txn.account;
    if (!acc) acc = lastAccountForBank[txn.bank];
    if (!acc) acc = "XXXX";
    lastAccountForBank[txn.bank] = acc;

    const key = `${txn.bank}_${acc}`;

    if (!accounts[key]) {
      accounts[key] = { bank: txn.bank, account: acc, balance: null, transactions: [] };
    }

    if (txn.balance !== null && txn.balance !== undefined) {
      accounts[key].balance = txn.balance;
    }
    accounts[key].transactions.push(txn);
  }

  return Object.values(accounts).filter((a: any) => a.balance !== null);
}
