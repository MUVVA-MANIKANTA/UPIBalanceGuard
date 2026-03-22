import React, { useEffect, useState, useRef } from "react";
import {
  View, Text, StyleSheet, TextInput,
  PermissionsAndroid, Platform, ScrollView,
  StatusBar, SafeAreaView, TouchableOpacity,
  NativeEventEmitter, NativeModules, Alert, Modal, Button, Dimensions, Keyboard, TouchableWithoutFeedback
} from "react-native";
import { LineChart, BarChart } from "react-native-chart-kit";
import SmsListener from "react-native-android-sms-listener";
import SmsAndroid from "react-native-get-sms-android";
import AsyncStorage from "@react-native-async-storage/async-storage";
import PushNotification from "react-native-push-notification";
import { buildAccounts } from "./accountEngine";
import { parseSMS, parseSMSMulti, smsHash, SMSParseResult } from "./smsParser";
import { runAIAlerts } from "./alertEngine";
import { detectAnomaly } from "./anomalyEngine";


// ─── Native module bridge (ServiceControl.java) ───────────────────────────────
const { ServiceControl } = NativeModules;
const ServiceControlEmitter = ServiceControl
  ? new NativeEventEmitter(ServiceControl)
  : null;

const STORAGE_KEY = "TXN_LEDGER_V6";  // bump to v6 to force clean re-parse with updated logic constants
const MIN_BAL_STORAGE = "MIN_BALANCE_SETTINGS_V1";
const ACC_TYPE_STORAGE = "ACC_TYPE_SETTINGS_V1";
const BUDGETS_STORAGE = "BUDGETS_SETTINGS_V1";
const MAX_TXN = 500;              // store up to 500 max locally
const PERIODIC_HOURS = 3;                 // safety scan interval

interface Transaction {
  id: string;
  hash: string;
  amount: number;
  type: "debit" | "credit";
  balance: number | null;
  sender: string;
  bank: string;
  account: string | null;
  merchant: string | null;
  upiApp: string | null;
  category: string;
  reference: string | null;
  timestamp: number;
  date: string;
  time: string;
  source: "sms" | "notification" | "periodic" | "reconciled" | "manual";
  isUnusual?: boolean;
}

const CATEGORY_ICONS: Record<string, string> = {
  Food: "🍔", Shopping: "🛍️", Transport: "🚗",
  Entertainment: "🎬", Utilities: "💡", Transfer: "💸",
};

export default function App() {
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [accounts, setAccounts] = useState<any[]>([]);
  const [spending, setSpending] = useState(0);
  const [income, setIncome] = useState(0);
  const [catSpend, setCatSpend] = useState<Record<string, number>>({});
  const [insights, setInsights] = useState<any>({});
  const [analytics, setAnalytics] = useState<any>({});
  const [minSettings, setMinSettings] = useState<Record<string, number>>({});
  const [logs, setLogs] = useState<string[]>([]);
  const [notifEnabled, setNotifEnabled] = useState<boolean | null>(null);
  const [scanning, setScanning] = useState(false);
  const [allTxnsModal, setAllTxnsModal] = useState(false);
  const [manualModal, setManualModal] = useState(false);
  const [manualAmount, setManualAmount] = useState("");
  const [manualType, setManualType] = useState<"debit" | "credit">("debit");
  const [manualBank, setManualBank] = useState("");
  const [manualAccount, setManualAccount] = useState("");
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  const [inputVals, setInputVals] = useState<Record<string, string>>({});
  const [currentView, setCurrentView] = useState<'main' | 'spent_chart' | 'income_chart' | 'transactions' | 'net_chart'>('main');
  const [accTypes, setAccTypes] = useState<Record<string, string>>({});
  const [timeFilter, setTimeFilter] = useState<'all' | 'today' | 'yesterday' | 'this_week' | 'month' | 'year' | 'custom'>('all');
  const [startDate, setStartDate] = useState<string | null>(null);
  const [endDate, setEndDate] = useState<string | null>(null);
  const [customModal, setCustomModal] = useState(false);
  const [customStartInput, setCustomStartInput] = useState("");
  const [customEndInput, setCustomEndInput] = useState("");
  const [hideBalances, setHideBalances] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [budgets, setBudgets] = useState<Record<string, number>>({});
  const [budgetModal, setBudgetModal] = useState(false);
  const [budgetInputs, setBudgetInputs] = useState<Record<string, string>>({});

  const txnRef = useRef<Transaction[]>([]);
  const hashSet = useRef<Set<string>>(new Set());
  const alertedRef = useRef<Set<string>>(new Set());
  const minSettingsRef = useRef<Record<string, number>>({});

  // ─── Log helper ─────────────────────────────────────────────────────────────
  function addLog(msg: string) {
    setLogs(prev => [`${new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })} ${msg}`, ...prev].slice(0, 20));
  }

  // ─── Filter Helpers ─────────────────────────────────────────────────────────
  function parseDate(str: string) {
    const parts = str.split('/');
    if (parts.length !== 3) return null;
    const day = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const year = parseInt(parts[2], 10);
    const d = new Date(year, month, day);
    d.setHours(0,0,0,0);
    return d;
  }

  function matchesFilter(timestamp: number, filter: string) {
    const d = new Date(timestamp); d.setHours(0,0,0,0);
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);

    if (filter === 'today') return timestamp >= today.getTime();
    if (filter === 'yesterday') return timestamp >= yesterday.getTime() && timestamp < today.getTime();
    if (filter === 'this_week') {
      const day = now.getDay();
      const diff = now.getDate() - day + (day === 0 ? -6 : 1);
      const startOfWeek = new Date(now.getFullYear(), now.getMonth(), diff);
      startOfWeek.setHours(0,0,0,0);
      return timestamp >= startOfWeek.getTime();
    }
    if (filter === 'month') return d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
    if (filter === 'year') return d.getFullYear() === now.getFullYear();
    if (filter === 'custom') {
      if (!startDate || !endDate) return false;
      const start = parseDate(startDate);
      const end = parseDate(endDate);
      if (!start || !end) return false;
      return d >= start && d <= end;
    }
    return true; 
  }

  // ─── Account Types Logic ──────────────────────────────────────────────────────
  async function loadAccTypes() {
    try {
      const data = await AsyncStorage.getItem(ACC_TYPE_STORAGE);
      const settings = data ? JSON.parse(data) : {};
      setAccTypes(settings);
    } catch (e) {}
  }

  async function saveAccType(bankKey: string, type: string) {
    try {
      const updated = { ...accTypes, [bankKey]: type };
      await AsyncStorage.setItem(ACC_TYPE_STORAGE, JSON.stringify(updated));
      setAccTypes(updated);
    } catch (e) {}
  }
  
  // ─── Budget Logic ───────────────────────────────────────────────────────────
  async function loadBudgets() {
    try {
      const data = await AsyncStorage.getItem(BUDGETS_STORAGE);
      if (data) setBudgets(JSON.parse(data));
    } catch (e) {}
  }

  async function saveBudget(cat: string, amount: number) {
    try {
      const updated = { ...budgets, [cat]: amount };
      await AsyncStorage.setItem(BUDGETS_STORAGE, JSON.stringify(updated));
      setBudgets(updated);
    } catch (e) {}
  }

  // ─── 5️⃣ Minimum Balance logic ──────────────────────────────────────────────────
  async function loadMinBalance() {
    try {
      const data = await AsyncStorage.getItem(MIN_BAL_STORAGE);
      const settings = data ? JSON.parse(data) : {};
      setMinSettings(settings);
      minSettingsRef.current = settings;
      return settings;
    } catch (e) { console.error(e); return {}; }
  }

  async function saveMinBalance(bankKey: string, amount: number) {
    try {
      const updated = { ...minSettingsRef.current, [bankKey]: amount };
      await AsyncStorage.setItem(MIN_BAL_STORAGE, JSON.stringify(updated));
      setMinSettings(updated);
      minSettingsRef.current = updated;

      // 🔥 Force recalculation for UI response instantly
      const recalculatedAccs = buildAccounts(
        [...txnRef.current].sort((a, b) => a.timestamp - b.timestamp)
      ).map((acc: any) => {
        const key = acc.bank + "_" + (acc.account || "XXXX");
        return {
          ...acc,
          key,
          minBalance: updated[key] || 0,
        };
      });

      setAccounts(recalculatedAccs);

      // ✅ Trigger alert check instantly with fresh bounds
      checkMinBalance(recalculatedAccs, updated);

    } catch (e) { console.error(e); }
  }

  function checkMinBalance(accs: any[], minSet: Record<string, number>) {
    let alertMsg = "";

    for (const acc of accs) {
      if (!acc.minBalance) continue;

      if (acc.balance < acc.minBalance) {
        if (alertedRef.current.has(acc.key)) continue;
        alertedRef.current.add(acc.key);

        addLog(`🚨 LOW BAL: ${acc.bank} ₹${acc.balance}`);
        alertMsg += `${acc.bank} *${acc.account || "XXXX"}\nBalance ₹${acc.balance} (Min ₹${acc.minBalance})\n\n`;
      } else {
        // Reset the alert state if balance recovered
        if (alertedRef.current.has(acc.key)) {
          alertedRef.current.delete(acc.key);
        }
      }
    }

    if (alertMsg) {
      Alert.alert("Low Balance Alert 🚨", alertMsg.trim());
    }
  }

  function exportToCSV() {
    if (transactions.length === 0) { Alert.alert("Empty Ledger", "No transactions to export yet!"); return; }
    let csv = "Date,Time,Type,Amount,Merchant,Category,Bank\n";
    transactions.forEach(t => {
      const row = [`"${t.date}"`,`"${t.time}"`,`"${t.type.toUpperCase()}"`,`"${t.amount}"`,`"${t.merchant || t.sender || '-'}"`,`"${t.category || 'Other'}"`,`"${t.bank || '-'}"`].join(",");
      csv += row + "\n";
    });
    if (NativeModules.ServiceControl && NativeModules.ServiceControl.shareCSV) {
      NativeModules.ServiceControl.shareCSV(csv);
    } else {
      Alert.alert("Bridge Error", "Native module unavailable for CSV export.");
    }
  }

  function exportToPDF() {
    if (transactions.length === 0) { Alert.alert("Empty Ledger", "No transactions to export yet!"); return; }
    // Pass top 100 max to avoid arbitrary RAM crash locks on large arrays
    const jsonString = JSON.stringify(transactions.slice(0, 100)); 
    if (NativeModules.ServiceControl && NativeModules.ServiceControl.sharePDF) {
      NativeModules.ServiceControl.sharePDF(jsonString);
    } else {
      Alert.alert("Bridge Error", "Native module unavailable for PDF export.");
    }
  }

  function generateInsights(txns: any[]) {
    const now = new Date();
    const todayTxns = txns.filter(t => new Date(t.timestamp).toDateString() === now.toDateString());

    const yesterday = new Date();
    yesterday.setDate(now.getDate() - 1);
    const yesterdayTxns = txns.filter(t => new Date(t.timestamp).toDateString() === yesterday.toDateString());

    const todaySpend = todayTxns.filter(t => t.type === "debit").reduce((sum, t) => sum + t.amount, 0);
    const yesterdaySpend = yesterdayTxns.filter(t => t.type === "debit").reduce((sum, t) => sum + t.amount, 0);

    let changePercent = 0;
    if (yesterdaySpend > 0) {
      changePercent = ((todaySpend - yesterdaySpend) / yesterdaySpend) * 100;
    }

    const categoryMap: any = {};
    todayTxns.forEach(t => {
      if (t.type === "debit") {
        categoryMap[t.category] = (categoryMap[t.category] || 0) + t.amount;
      }
    });

    let topCategory = "None";
    let topAmount = 0;
    for (const cat in categoryMap) {
      if (categoryMap[cat] > topAmount) {
        topAmount = categoryMap[cat];
        topCategory = cat;
      }
    }

    const avg = txns.filter(t => t.type === "debit").reduce((s, t) => s + t.amount, 0) / Math.max(txns.filter(t => t.type === "debit").length, 1);
    const unusual = todayTxns.find(t => t.type === "debit" && t.amount > avg * 3);

    // 🕵️‍♂️ Subscription / Recurring Detector
    const subMap: Record<string, any[]> = {};
    txns.filter(t => t.type === "debit" && t.merchant).forEach(t => {
       const key = t.merchant;
       if (!subMap[key]) subMap[key] = [];
       subMap[key].push(t);
    });

    console.log("🕵️‍♂️ INSIGHTS: txns total =", txns.length);
    console.log("🕵️‍♂️ INSIGHTS: with merchant =", Object.keys(subMap).length);

    const detectedSubs: any[] = [];
    for (const merchant in subMap) {
       const list = subMap[merchant].sort((a, b) => a.timestamp - b.timestamp);
       if (list.length >= 2) {
          let resemblesRecurring = false;
          let intervalType = "Monthly";
          
          for (let i = 1; i < list.length; i++) {
             const gapDays = (list[i].timestamp - list[i-1].timestamp) / (1000 * 60 * 60 * 24);
             if (gapDays >= 25 && gapDays <= 35) {
                 resemblesRecurring = true;
                 intervalType = "Monthly";
             } else if (gapDays >= 6 && gapDays <= 8) {
                 resemblesRecurring = true;
                 intervalType = "Weekly";
             }
          }
          
          if (resemblesRecurring) {
              const avgAmount = list.reduce((sum, t) => sum + t.amount, 0) / list.length;
              detectedSubs.push({
                 merchant,
                 amount: avgAmount,
                 count: list.length,
                 interval: intervalType,
                 lastDate: list[list.length-1].date
              });
          }
       }
    }

    console.log("🕵️‍♂️ INSIGHTS: detected subs =", detectedSubs.length);
    return { todaySpend, changePercent: changePercent.toFixed(1), topCategory, unusual, subscriptions: detectedSubs };
  }

  function renderTxnCard(t: any) {
    if (!t || !t.id) return null;
    return (
      <View key={t.id} style={[s.txnCard, { borderLeftColor: t.type === "debit" ? "#FF5252" : "#69F0AE" }]}>
        <View style={s.txnRow}>
          <Text style={s.txnAmt}>
            {t.type === "debit" ? "🔻" : "🔺"} {fmt(t.amount)}
          </Text>
          <View style={s.txnRight}>
            {t.isUnusual && <Text style={{ color: "#FFC107", fontSize: 10, fontWeight: "bold", marginBottom: 2 }}>⚠️ UNUSUAL SPEND</Text>}
            <Text style={s.txnCat}>{CATEGORY_ICONS[t.category || "Transfer"] || "💸"} {t.category || "Transfer"}</Text>
            <Text style={s.txnSource}>{sourceIcon(t.source || "sms")} {t.source || "sms"}</Text>
          </View>
        </View>
        <View style={s.txnRow}>
          <Text style={s.txnBank}>
            {t.bank}{t.account ? ` *${t.account}` : ""}
            {t.upiApp ? `  ·  ${t.upiApp}` : ""}
          </Text>
          <Text style={s.txnBal}>
            {t.balance != null ? `Bal ${fmt(t.balance)}` : ""}
          </Text>
        </View>
        {!!t.merchant && <Text style={s.txnMerchant}>🏪 {t.merchant}</Text>}
        {!!t.reference && <Text style={s.txnRef}>🏷️ Ref: {t.reference}</Text>}
        <Text style={s.txnDate}>{t.date}  {t.time}</Text>
      </View>
    );
  }

  function generateAnalytics(transactions: any[]) {
    const dailySpent: any = {};
    const dailyEarned: any = {};
    const categoryMap: any = {};

    transactions.forEach(t => {
      const date = new Date(t.timestamp);
      // Format as DD/MM for proper chart grouping
      const day = date.toLocaleDateString("en-IN", { day: "2-digit", month: "2-digit" });

      if (t.type === "debit") {
        dailySpent[day] = (dailySpent[day] || 0) + t.amount;
        categoryMap[t.category] = (categoryMap[t.category] || 0) + t.amount;
      } else if (t.type === "credit") {
        dailyEarned[day] = (dailyEarned[day] || 0) + t.amount;
      }
    });

    return { dailySpent, dailyEarned, daily: dailySpent, categories: categoryMap };
  }

  // ─── Analytics ──────────────────────────────────────────────────────────────
  function calculate(list: Transaction[], customMinSettings?: Record<string, number>) {
    let spent = 0, earned = 0;
    const cats: Record<string, number> = {};

    // 🔥 Fallback to State Ref if not provided explicitly
    const currentMinSettings = customMinSettings || minSettingsRef.current;

    for (const t of list) {
      if (t.type === "debit") {
        spent += t.amount;
        cats[t.category] = (cats[t.category] || 0) + t.amount;
      }
      if (t.type === "credit") earned += t.amount;
    }

    setSpending(spent); setIncome(earned); setCatSpend(cats);
    setInsights(generateInsights(list));
    setAnalytics(generateAnalytics(list));

    const computedAccs = buildAccounts([...list].sort((a, b) => a.timestamp - b.timestamp)).map((acc: any) => {
      const key = acc.bank + "_" + (acc.account || "XXXX");
      return {
        ...acc,
        key,
        minBalance: currentMinSettings[key] || 0
      };
    });
    setAccounts(computedAccs);
    checkMinBalance(computedAccs, currentMinSettings);
  }

  // ─── Persist ────────────────────────────────────────────────────────────────
  async function save(list: Transaction[]) {
    console.log("💾 SAVE CALLED WITH:", list.length);
    if (!list || list.length === 0) {
      console.log("❌ Prevented empty overwrite");
      return;
    }
    list.sort((a, b) => b.timestamp - a.timestamp);
    const capped = list.slice(0, MAX_TXN);
    txnRef.current = capped;
    hashSet.current = new Set(capped.map(t => t.hash));
    setTransactions(capped);
    calculate(capped);
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(capped));
  }

  // ─── Build a transaction record from parsed SMS ──────────────────────────────
  function makeTxn(
    parsed: SMSParseResult,
    sender: string,
    timestamp: number,
    hash: string,
    source: Transaction["source"] = "sms",
    currentList: Readonly<Transaction[]> = []
  ): Transaction {
    const d = new Date(timestamp);

    // 🔴 Fraud Detection / Anomaly layer (Z-Score)
    let isUnusual = false;
    if (parsed.type === "debit") {
      isUnusual = detectAnomaly(parsed.amount, currentList);
    }

    return {
      id: `${timestamp}_${Math.random().toString(36).slice(2, 6)}`,
      hash,
      amount: parsed.amount,
      type: parsed.type,
      balance: parsed.balance ?? null,
      sender,
      bank: parsed.bank,
      account: parsed.account ?? null,
      merchant: parsed.merchant ?? null,
      upiApp: parsed.upiApp ?? null,
      category: parsed.category || "Transfer",
      reference: parsed.reference ?? null,
      timestamp,
      source,
      isUnusual,
      date: d.toLocaleDateString("en-IN"),
      time: d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
    };
  }

  // ─── Ingest a single SMS body (used by live listener, periodic scan, notif) ─
  async function ingestSMS(
    body: string,
    sender: string,
    timestamp: number,
    source: Transaction["source"] = "sms"
  ) {
    if (!isTransactionSMS(body, sender)) return;

    // parseSMSMulti returns 1..N results (handles mini-statements)
    const parsedList = parseSMSMulti(body, sender);
    if (parsedList.length === 0) return;

    const bodyHash = smsHash(sender + body);

    // If the entire SMS body hash already ingested, skip all its lines
    if (hashSet.current.has(bodyHash)) return;

    const updated = [...txnRef.current];
    let latestTx: Transaction | null = null;
    let added = false;

    for (let li = 0; li < parsedList.length; li++) {
      const parsed = parsedList[li];
      const lineHash = parsedList.length > 1 ? `${bodyHash}_${li}` : bodyHash;
      if (hashSet.current.has(lineHash)) continue;
      hashSet.current.add(lineHash);
      const txnTs = parsedList.length > 1 ? timestamp + li : timestamp;

      latestTx = makeTxn(parsed, sender, txnTs, lineHash, source, updated);
      updated.push(latestTx);
      added = true;
    }

    if (added && latestTx) {
      hashSet.current.add(bodyHash); // prevent re-delivery of same SMS
      const reconciled = runBalanceEngine(updated);
      txnRef.current = reconciled;
      setTransactions(reconciled);
      await save(reconciled);
      calculate(reconciled);
      checkMinBalance(reconciled, minSettingsRef.current);

      // 🔥 Trigger Native AI Push Alerts
      const alerts = runAIAlerts(reconciled, minSettingsRef.current, latestTx);
      alerts.forEach(alert => {
        PushNotification.localNotification({
          channelId: "finance-alerts",
          title: alert.title,
          message: alert.message,
        });
      });

      for (const parsed of parsedList) {
        addLog(`${source === "notification" ? "🔔" : "💬"} ${parsed.type.toUpperCase()} ₹${parsed.amount} · ${parsed.bank}`);
      }
      const last = parsedList[parsedList.length - 1];
      if (last.balance) addLog(`🏦 Bal ₹${last.balance}`);
    }
  }

  // ─── 6️⃣ Running Balance Engine ───────────────────────────────────────────────
  function runBalanceEngine(list: Transaction[]): Transaction[] {
    try {
      if (!list || list.length === 0) return list;

      // ✅ 1. Clone (never mutate original)
      const txns = [...list];

      // ✅ 2. Sort by time (old → new)
      txns.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));

      // ✅ 3. Track balances per account
      const accountBalances: Record<string, number> = {};
      const initialized: Record<string, boolean> = {}; // track if account has been seeded
      const result: Transaction[] = [];

      for (const txn of txns) {
        try {
          const accountKey = txn.bank + "_" + (txn.account || "XXXX");

          if (!initialized[accountKey]) {
            // 🛡️ FIRST TXN OF ACCOUNT: Seed the baseline balance
            if (txn.balance !== null && txn.balance !== undefined) {
              accountBalances[accountKey] = txn.balance;
            } else {
              accountBalances[accountKey] = 0;
            }
            initialized[accountKey] = true;
            
            // Apply current amount backwards if we are seeding from explicit balance below
            if (txn.balance !== null && txn.balance !== undefined) {
               // Balance is AFTER txn; no gap check needed for first index
               accountBalances[accountKey] = txn.balance + (txn.type === "debit" ? txn.amount : -txn.amount);
            }
          }

          let prevBalance = accountBalances[accountKey] || 0;
          let calculatedBalance = prevBalance;

          // ✅ 4. Apply current transaction safely
          if (txn.type === "credit") {
            calculatedBalance += txn.amount || 0;
          } else if (txn.type === "debit") {
            calculatedBalance -= txn.amount || 0;
          }

          // 🛡️ RECONCILIATION GAP DETECTED
          if (txn.balance !== null && txn.balance !== undefined) {
            const gap = calculatedBalance - txn.balance;

            if (Math.abs(gap) >= 1) { // Ignore rounding errors for fraction paise
              const healingTxn: Transaction = {
                id: `rec_${txn.timestamp}_${Math.random().toString(36).slice(2, 6)}`,
                hash: `rec_${txn.hash}`,
                amount: Math.abs(gap),
                type: gap > 0 ? "debit" : "credit",
                balance: prevBalance + (gap > 0 ? -Math.abs(gap) : Math.abs(gap)), // balance before the main txn
                sender: "System",
                bank: txn.bank,
                account: txn.account || null,
                merchant: "Automatic Balance Healing",
                upiApp: null,
                category: "Adjustment",
                reference: null,
                timestamp: txn.timestamp - 1, // insert right before current txn
                source: "reconciled",
                date: txn.date,
                time: txn.time,
                isUnusual: false
              };
              result.push(healingTxn);

              // Correct current calculated balance with gap applied
              calculatedBalance = txn.balance;
            }
          }

          // ✅ 5. Store updated balance
          accountBalances[accountKey] = calculatedBalance;

          // ✅ 6. Attach computed balance to original txn
          result.push({
            ...txn,
            balance: calculatedBalance,
          });

        } catch (innerErr) {
          console.log("⚠️ TXN ERROR:", innerErr, txn);
          // 🔥 NEVER DROP — push original
          result.push(txn);
        }
      }

      console.log("⚙️ ENGINE INPUT:", list.length);
      console.log("⚙️ ENGINE OUTPUT:", result.length);

      return result.sort((a, b) => b.timestamp - a.timestamp);

    } catch (err) {
      console.log("❌ ENGINE CRASH:", err);
      // 🔥 FAIL-SAFE: RETURN ORIGINAL DATA
      return list;
    }
  }

  // ─── 8️⃣ Manual Transaction Entry ─────────────────────────────────────────────
  async function addManualTransaction() {
    if (!manualAmount || isNaN(Number(manualAmount))) {
      Alert.alert("Invalid Amount");
      return;
    }
    const ts = Date.now();
    const txn: Transaction = {
      id: `${ts}_${Math.random().toString(36).slice(2, 6)}`,
      hash: `manual_${ts}`,
      amount: parseFloat(manualAmount),
      type: manualType,
      balance: null,
      sender: "Manual",
      bank: manualBank || "Manual Bank",
      account: manualAccount || "Cash Wallet",
      merchant: "Manual Entry",
      upiApp: null,
      category: "Manual",
      reference: null,
      timestamp: ts,
      source: "manual",
      isUnusual: false,
      date: new Date(ts).toLocaleDateString("en-IN"),
      time: new Date(ts).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
    };
    const updated = [txn, ...txnRef.current];
    const reconciled = runBalanceEngine(updated);
    await save(reconciled);
    setManualModal(false);
    setManualAmount("");
    setManualBank("");
    setManualAccount("");
    addLog(`✏️ MANUAL ${manualType.toUpperCase()} ₹${txn.amount} added`);
  }

  // ─── Load persisted data ──────────────────────────────────────────────────────
  async function loadLedger() {
    try {
      const data = await AsyncStorage.getItem(STORAGE_KEY);
      if (data) {
        let all: Transaction[] = JSON.parse(data);
        console.log("Loaded ledger:", all.length);
        txnRef.current = all;
        hashSet.current = new Set(all.map(t => t.hash));
        setTransactions(all);
        calculate(all);
        addLog(`📂 Loaded ${all.length} records`);
      }
    } catch (e) { console.error(e); }
  }

  // ─── Permissions ──────────────────────────────────────────────────────────────
  async function requestSMS() {
    if (Platform.OS !== "android") return true;
    try {
      const granted = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.READ_SMS,
        PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
      ]);
      console.log("Permissions:", granted);
      if (granted["android.permission.READ_SMS"] !== "granted") {
        Alert.alert("Permission Required", "SMS permission denied");
        return false;
      }
      return true;
    } catch (err) {
      console.log("Permission error:", err);
      return false;
    }
  }

  function fetchAllSMS(count: number = 2000): Promise<any[]> {
    return new Promise((resolve, reject) => {
      const filter = { box: "inbox", maxCount: count };
      SmsAndroid.list(
        JSON.stringify(filter),
        (fail: any) => {
          console.log("SMS FAIL:", fail);
          reject(fail);
        },
        (count: number, smsList: string) => {
          try {
            const arr = JSON.parse(smsList);
            console.log("SMS COUNT:", count, "Length:", arr.length);
            resolve(arr);
          } catch (e) {
            console.log("PARSE ERROR:", e);
            reject(e);
          }
        }
      );
    });
  }

  function isTransactionSMS(body: string, sender: string): boolean {
    const text = body.toLowerCase();
    const s = sender.toUpperCase();

    // ─────────────────────────────
    // ❌ 1. HARD REJECT (instant kill promo)
    // ─────────────────────────────
    const hardRejectPatterns = [
      /offer/i, /win/i, /free/i, /sale/i, /discount/i, /off/i, /coupon/i,
      /promo/i, /deal/i, /booster/i, /grab/i, /movie/i, /ticket/i, /click/i
      // Note: Removed 'http/www/cashback' here because legitimate bank alerts append links to report fraude
    ];

    if (hardRejectPatterns.some(r => r.test(body))) {
      return false;
    }

    // ─────────────────────────────
    // 🏦 2. TRUSTED SENDER BOOST
    // ─────────────────────────────
    const trustedSender =
      s.includes("HDFC") || s.includes("SBI") || s.includes("ICICI") ||
      s.includes("AXIS") || s.includes("KOTAK") || s.includes("YESBANK") ||
      s.includes("PAYTM") || s.includes("GPAY") || s.includes("PHONEPE") ||
      s.includes("AMAZON") || s.includes("BANK");

    // ─────────────────────────────
    // 💰 3. MUST HAVE AMOUNT
    // ─────────────────────────────
    const hasAmount = /(?:₹|rs\.?:?|inr)\s?[\d,]+(?:\.\d+)?/i.test(body);
    if (!hasAmount) return false;

    // ─────────────────────────────
    // ⚡ 4. STRONG TRANSACTION ACTIONS
    // ─────────────────────────────
    const actionPatterns = [
      /debited/i, /credited/i, /sent/i, /received/i, /paid/i, /payment/i,
      /txn/i, /transaction/i, /withdrawn/i, /deposit/i, /upi/i, /a\/c/i, /spent/i
    ];

    const hasAction = actionPatterns.some(r => r.test(body));

    // ─────────────────────────────
    // 🧠 5. STRUCTURED BANK FORMAT (VERY POWERFUL)
    // ─────────────────────────────
    const looksLikeBankSMS =
      /a\/c/i.test(body) || /\btxn\b/i.test(body) ||
      /\bupi\b/i.test(body) || /available balance/i.test(body);

    // ─────────────────────────────
    // 🎯 FINAL DECISION
    // ─────────────────────────────

    // ✅ Case 1: Trusted sender + amount + action
    if (trustedSender && hasAmount && hasAction) return true;

    // ✅ Case 2: Strong action + amount
    if (hasAction && hasAmount) return true;

    // ✅ Case 3: Structured bank format
    if (looksLikeBankSMS && hasAmount) return true;

    return false;
  }

  // ─── 1️⃣ Initial Full Inbox Scan (up to 10000 messages) ───────────────────────
  async function scanInbox(force = false) {
    try {
      setScanning(true);
      if (force) {
        setTransactions([]);
        addLog("🧹 Preparing rescan...");
      }
      addLog("🔍 Scanning inbox...");

      // 🔥 INCREMENTAL SYNC: Only scan last 80 messages if cache exists
      const isIncremental = !force && txnRef.current.length > 0;
      const fetchCount = isIncremental ? 80 : 2000;

      const messages = await fetchAllSMS(fetchCount);
      if (!messages || messages.length === 0) {
        addLog("⚠️ No SMS found");
        setScanning(false);
        return;
      }
      addLog(`📩 Total SMS: ${messages.length}`);

      messages.sort((a: any, b: any) => parseInt(a.date) - parseInt(b.date));

      let added = 0;
      let loopIndex = 0;
      const workHashSet = force ? new Set<string>() : new Set(hashSet.current);
      const batch: Transaction[] = force ? [] : [...txnRef.current];

      for (const msg of messages) {
        loopIndex++;
        try {
          // 🛡️ Yield back to JS thread every 150 items to prevent Frame-Drops or ANR locks on massive datasets
          if (loopIndex % 150 === 0) {
            await new Promise(resolve => setTimeout(resolve, 1));
          }
          
          let body = (msg.body || "").toString().trim();

          const sender = msg.address as string || "Unknown";
          const timestamp = msg.date && !isNaN(Number(msg.date)) ? Number(msg.date) : Date.now();

          const lowerBody = body.toLowerCase();
          const isOtp = lowerBody.includes("otp") || lowerBody.includes("password") || lowerBody.includes("verification code");
          const isTxn = lowerBody.includes("credited") || lowerBody.includes("debited") || lowerBody.includes("spent") || lowerBody.includes("balance") || lowerBody.includes("txn");

          // 🚫 1. Skip OTP / Auth
          if (isOtp && !isTxn) {
            continue;
          }

          // 🚫 2. Skip Non-Transaction / Promo SMS
          if (!isTransactionSMS(body, sender)) {
            console.log("🚫 FILTERED NON-TXN:", body);
            continue;
          }

          const bodyHash = smsHash(sender + body);

          console.log("📩 SMS:", body);
          let parsedList = parseSMSMulti(body, sender);
          if (parsedList.length === 0) {
            const fallback = parseSMS(body, sender);
            if (fallback) parsedList = [fallback];
          }
          console.log("📊 PARSED:", parsedList.length);

          if (parsedList.length === 0) {
            console.log("❌ FAILED PARSE:", body);
            addLog(`❌ Fail: ${body.substring(0, 30)}`);
            continue;
          }

          for (let li = 0; li < parsedList.length; li++) {
            const parsed = parsedList[li];
            const lineHash = parsedList.length > 1 ? `${bodyHash}_${li}` : bodyHash;

            if (workHashSet.has(lineHash)) continue;

            workHashSet.add(lineHash);

            batch.push(
              makeTxn(
                parsed,
                sender,
                parsedList.length > 1 ? timestamp + li : timestamp,
                lineHash,
                "sms",
                batch
              )
            );

            added++;
            console.log("✅ ADDING TXN:", parsed.amount, parsed.type);
          }
        } catch (err) {
          console.log("❌ SMS ERROR:", err, msg);
          const errMsg = err instanceof Error ? err.message : String(err);
          addLog(`❌ Err: ${errMsg.substring(0, 30)}`);
          continue; // 🔥 DO NOT BREAK LOOP
        }
      }

      console.log("🔥 FINAL BATCH LENGTH:", batch.length);
      console.log("🚀 BEFORE ENGINE:", batch.length);
      const reconciled = runBalanceEngine(batch);
      console.log("🚀 AFTER ENGINE:", reconciled.length);

      addLog(`💰 Parsed: ${added} new records`);
      if (batch.length > 0) {
        await save(reconciled);
        if (force) hashSet.current = workHashSet; // Commit safe re-parse hash states
      } else {
        addLog("⚠️ No valid transactions found — keeping old data");
      }

      addLog(`✅ Inbox scan done`);
      setScanning(false);
    } catch (err) {
      console.log("SCAN ERROR:", err);
      addLog("❌ Scan error (check console)");
      setScanning(false);
    }
  }

  // ─── 2️⃣ Periodic Safety Scan scheduling ──────────────────────────────────────
  function schedulePeriodicScan() {
    if (!ServiceControl) return;
    ServiceControl.schedulePeriodicScan(PERIODIC_HOURS);
    addLog(`⏰ Periodic scan scheduled every ${PERIODIC_HOURS}h`);
  }

  // ─── 3️⃣ Notification Access check ───────────────────────────────────────────
  async function checkNotificationAccess() {
    if (!ServiceControl) return;
    try {
      const enabled: boolean = await ServiceControl.isNotificationAccessEnabled();
      setNotifEnabled(enabled);
      if (!enabled) {
        addLog("⚠️ Notification access NOT granted");
      } else {
        addLog("🔔 Notification listener active");
      }
    } catch { /* ServiceControl may be null on first run */ }
  }

  // ─── 1️⃣ + 3️⃣ + 4️⃣ Real-time SMS + Notification listener ─────────────────────
  function startLiveListeners() {
    addLog("📡 Live SMS listener active");

    // Primary SMS receiver (react-native-android-sms-listener)
    SmsListener.addListener(async (msg: any) => {
      await ingestSMS(
        msg.body || "",
        msg.originatingAddress || "Unknown",
        msg.timestamp || Date.now(),
        "sms"
      );
    });

    // Secondary: events from SmsBackupWorker (periodic) + NotificationMonitorService
    if (ServiceControlEmitter) {
      ServiceControlEmitter.addListener("onSmsReceived", async (event: any) => {
        const source: Transaction["source"] = event.isNotification ? "notification" : "periodic";
        await ingestSMS(event.body || "", event.originatingAddress || "Unknown", parseInt(event.date) || Date.now(), source);
      });
    }
  }

  // ─── Start Foreground Service ─────────────────────────────────────────────────
  function startMonitorService() {
    if (!ServiceControl) return;
    try { ServiceControl.startService(); } catch { /* ignore */ }
  }

  // ─── Boot sequence ────────────────────────────────────────────────────────────
  async function init() {
    try {
      addLog("🚀 App Start");
      const minSet = await loadMinBalance();
      await loadAccTypes();
      await loadBudgets();

      // ✅ LOAD STORED DATA FIRST
      const stored = await AsyncStorage.getItem(STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        txnRef.current = parsed;
        hashSet.current = new Set(parsed.map((t: any) => t.hash));
        setTransactions(parsed);
        calculate(parsed, minSet);
        addLog("📦 Loaded from storage: " + parsed.length);
      } else {
        addLog("📭 No stored data found");
      }

      const ok = await requestSMS();
      if (!ok) { addLog("❌ SMS permissions denied"); return; }
      await checkNotificationAccess();
      // Removed startMonitorService() from initial boot up inside init() to avoid starting ForegroundService before any explicit user interactions on Android 12+ frames.
      // startMonitorService();
      schedulePeriodicScan();

      // ✅ THEN SCAN (SAFE MODE)
      await scanInbox(false);
      startLiveListeners();
    } catch (e) {
      console.log("INIT ERROR", e);
    }
  }

  useEffect(() => { init(); }, []);

  useEffect(() => {
    console.log("📊 UI TRANSACTIONS:", transactions.length);
  }, [transactions]);

  const fmt = (n: number | null | undefined) =>
    hideBalances ? "₹ • • • •" : `₹${(n ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}` ;

  const sourceIcon = (s: string) => {
    if (s === "notification") return "🔔";
    if (s === "periodic") return "⏰";
    if (s === "reconciled") return "🔍";
    if (s === "manual") return "✏️";
    return "💬";
  };

  const getGroupedTxns = (list: Transaction[]) => {
    const groups: Record<string, Transaction[]> = {};
    list.forEach(t => {
      const d = new Date(t.timestamp);
      const today = new Date();
      const yest = new Date(); yest.setDate(yest.getDate() - 1);
      let label = d.toLocaleDateString("en-IN", { day: 'numeric', month: 'short', year: 'numeric' });
      if (d.toDateString() === today.toDateString()) label = "Today";
      else if (d.toDateString() === yest.toDateString()) label = "Yesterday";
      if (!groups[label]) groups[label] = [];
      groups[label].push(t);
    });
    return groups;
  };

  const filteredTransactions = transactions.filter(t => 
    matchesFilter(t.timestamp, timeFilter) &&
    (selectedAccounts.length === 0 || (t.bank && selectedAccounts.includes(`${t.bank}_${t.account || "XXXX"}`))) &&
    (!searchQuery || (t.merchant && t.merchant.toLowerCase().includes(searchQuery.toLowerCase())) || (t.sender && t.sender.toLowerCase().includes(searchQuery.toLowerCase())) || (t.category && t.category.toLowerCase().includes(searchQuery.toLowerCase())))
  );

  console.log("TOTAL TXNS:", transactions.length);
  console.log("FILTERED TXNS:", filteredTransactions.length);

  const screenWidth = Dimensions.get("window").width;

  // ─── Analytics Chart Prep ───
  const dailyLabelsRaw = Object.keys(analytics.daily || {}).slice(-7);
  const dailyValues = dailyLabelsRaw.length ? dailyLabelsRaw.map(l => analytics.daily[l]) : [0];
  const shortLabels = dailyLabelsRaw.length ? dailyLabelsRaw.map(d =>
    new Date(d).toLocaleDateString("en-IN", { weekday: "short" })
  ) : ["-"];

  const sortedCategories = Object.entries(analytics.categories || {}).sort((a: any, b: any) => b[1] - a[1]);
  const categoryLabels = sortedCategories.length ? sortedCategories.map(c => c[0]).slice(0, 5) : ["None"];
  const categoryValues = sortedCategories.length ? sortedCategories.map(c => c[1] as number).slice(0, 5) : [0];

  const hasDaily = dailyLabelsRaw.length > 0;
  const hasCategories = sortedCategories.length > 0;

  if (currentView === 'spent_chart' || currentView === 'income_chart' || currentView === 'net_chart') {
    const isSpent = currentView === 'spent_chart';
    const isNet = currentView === 'net_chart';
    
    const dataMapSpent = analytics.dailySpent || {};
    const dataMapEarned = analytics.dailyEarned || {};
    const combinedKeys = Array.from(new Set([...Object.keys(dataMapSpent), ...Object.keys(dataMapEarned)]));

    const sortedKeys = combinedKeys.sort((a, b) => {
      const partsA = a.split('/').map(Number);
      const partsB = b.split('/').map(Number);
      if (partsA[1] !== partsB[1]) return partsA[1] - partsB[1];
      return partsA[0] - partsB[0];
    });

    const labels = sortedKeys.slice(-6);
    const values = labels.map(l => {
       if (isSpent) return dataMapSpent[l] || 0;
       if (currentView === 'income_chart') return dataMapEarned[l] || 0;
       return (dataMapEarned[l] || 0) - (dataMapSpent[l] || 0);
    });

    return (
      <SafeAreaView style={[s.container, { padding: 16 }]}>
        <StatusBar barStyle="light-content" backgroundColor="#0D0D0D" />
        <Text style={{ color: "#FFF", fontSize: 22, fontWeight: "bold", marginBottom: 4 }}>
          {isSpent ? "Expenditure Trends" : isNet ? "Net Margin Trends" : "Income Trends"}
        </Text>
        <Text style={{ color: "#888", fontSize: 13, marginBottom: 24 }}>Daily tracking for last active days</Text>
        {labels.length > 0 ? (
          <LineChart
            data={{
              labels,
              datasets: [{ data: values }]
            }}
            width={Dimensions.get("window").width - 32}
            height={240}
            chartConfig={{
              backgroundColor: "#171821",
              backgroundGradientFrom: "#14151C",
              backgroundGradientTo: "#171821",
              decimalPlaces: 0,
              color: (opacity = 1) => isSpent ? `rgba(255, 82, 82, ${opacity})` : isNet ? `rgba(0, 122, 255, ${opacity})` : `rgba(105, 240, 174, ${opacity})`,
              labelColor: (opacity = 1) => `rgba(136, 136, 136, ${opacity})`,
              style: { borderRadius: 16 },
              propsForDots: { r: "4", strokeWidth: "1", stroke: isSpent ? "#FF5252" : isNet ? "#007AFF" : "#69F0AE" }
            }}
            bezier
            style={{ marginVertical: 8, borderRadius: 16, alignSelf: 'center' }}
          />
        ) : <Text style={{ color: "#888", marginTop: 20 }}>No sufficient data to display trendlines.</Text>}

        <TouchableOpacity onPress={() => setCurrentView('main')} style={{ marginTop: 25, flexDirection: 'row', alignItems: 'center' }}>
          <Text style={{ color: "#007AFF", fontSize: 16, fontWeight: 'bold' }}>⬅ Back to Dashboard</Text>
        </TouchableOpacity>
      </SafeAreaView>
    );
  }


  // ─── UI ───────────────────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={s.container}>
      <StatusBar barStyle="light-content" backgroundColor="#0D0D0D" />

      {/* Header */}
      <View style={s.header}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start" }}>
          <View>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
               <Text style={s.headerTitle}>UPI Balance Guard </Text>
               <TouchableOpacity 
                 onPress={() => setHideBalances(!hideBalances)} 
                 style={{ 
                   backgroundColor: hideBalances ? "#142235" : "#222", 
                   padding: 6, 
                   borderRadius: 8, 
                   marginLeft: 6,
                   borderWidth: 1,
                   borderColor: hideBalances ? "#007AFF" : "#333"
                 }}
               >
                  <Text style={{ fontSize: 13 }}>{hideBalances ? "👁️" : "🙈"}</Text>
               </TouchableOpacity>
            </View>
            <Text style={s.headerSub}>v5 · 99% Accuracy Engine</Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            {scanning ? (
              <Text style={s.scanBadge}>🔍 Scanning…</Text>
            ) : (
              <TouchableOpacity onPress={() => scanInbox(true)} style={{ backgroundColor: "#222", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16 }}>
                <Text style={{ color: "#FFF", fontSize: 11, fontWeight: "bold" }}>🔄 Rescan</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* Reliability status row */}
        <View style={s.statusRow}>
          <View style={[s.statusChip, { borderColor: "#4CAF50" }]}>
            <Text style={s.statusText}>📡 SMS</Text>
          </View>
          <View style={[s.statusChip, { borderColor: notifEnabled ? "#4CAF50" : "#FF5252" }]}>
            <TouchableOpacity
              onPress={() => {
                if (!notifEnabled && ServiceControl) {
                  Alert.alert(
                    "Enable Notification Access",
                    "Grant notification access so UPI Balance Guard can detect payments from Google Pay, PhonePe, and Paytm even when SMS is delayed.",
                    [
                      { text: "Cancel", style: "cancel" },
                      { text: "Open Settings", onPress: () => ServiceControl.openNotificationAccessSettings() },
                    ]
                  );
                }
              }}
            >
              <Text style={[s.statusText, { color: notifEnabled ? "#4CAF50" : "#FF5252" }]}>
                🔔 Notif {notifEnabled === null ? "…" : notifEnabled ? "✓" : "✗"}
              </Text>
            </TouchableOpacity>
          </View>
          <View style={[s.statusChip, { borderColor: "#FFC107" }]}>
            <Text style={s.statusText}>⏰ {PERIODIC_HOURS}h Scan</Text>
          </View>
          <View style={[s.statusChip, { borderColor: "#2196F3" }]}>
            <Text style={s.statusText}>🔍 Reconcile</Text>
          </View>
        </View>
        </View>
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
        <TouchableWithoutFeedback onPress={() => { setSelectedAccounts([]); Keyboard.dismiss(); }}>
          <View style={{ flex: 1 }}>

        {/* 🕒 Timeline & Summary Container */}
        <View style={{ backgroundColor: "#14151F", marginHorizontal: 16, marginTop: 12, borderRadius: 16, padding: 12, borderWidth: 1, borderColor: "#2A2A2A" }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxHeight: 50 }} contentContainerStyle={{ gap: 8, paddingHorizontal: 4, marginBottom: 12 }}>
            {['all', 'today', 'yesterday', 'this_week', 'month', 'year', 'custom'].map((f: any) => {
              const monthName = new Date().toLocaleDateString("en-IN", { month: "long" });
              const label = f === 'all' ? 'All Time' : f === 'this_week' ? 'This Week' : f === 'custom' ? (startDate && endDate ? `${startDate.substring(0,5)}-${endDate.substring(0,5)}` : 'Custom') : f === 'month' ? monthName : f.charAt(0).toUpperCase() + f.slice(1);
              const active = timeFilter === f;
              return (
                <TouchableOpacity
                  key={f}
                  onPress={() => {
                    if (f === 'custom') {
                      setCustomModal(true);
                    } else {
                      setTimeFilter(f);
                      setStartDate(null); setEndDate(null);
                    }
                  }}
                  style={{
                    backgroundColor: active ? "#007AFF" : "#1A1C24",
                    paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20,
                    borderWidth: 1, borderColor: active ? "#007AFF" : "#2A2A2A"
                  }}
                >
                  <Text style={{ color: active ? "#FFF" : "#AAA", fontSize: 12, fontWeight: "bold" }}>
                    {label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          <View style={{ flexDirection: "row", marginTop: 4 }}>
            <TouchableOpacity onPress={() => setCurrentView('spent_chart')} style={[s.statCard, { borderColor: "#FF5252", marginHorizontal: 3, backgroundColor: "#1A1C24", padding: 12 }]}>
              <Text style={s.statLabel}>SPENT</Text>
              <Text style={[s.statVal, { color: "#FF5252", fontSize: 16 }]} numberOfLines={1}>
                {fmt(transactions.filter(t => t.type === "debit" && matchesFilter(t.timestamp, timeFilter)).reduce((sum, t) => sum + t.amount, 0))}
              </Text>
              <Text style={{ color: "#888", fontSize: 9, marginTop: 4 }}>Graph 📊</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setCurrentView('income_chart')} style={[s.statCard, { borderColor: "#69F0AE", marginHorizontal: 3, backgroundColor: "#1A1C24", padding: 12 }]}>
              <Text style={s.statLabel}>INCOME</Text>
              <Text style={[s.statVal, { color: "#69F0AE", fontSize: 16 }]} numberOfLines={1}>
                {fmt(transactions.filter(t => t.type === "credit" && matchesFilter(t.timestamp, timeFilter)).reduce((sum, t) => sum + t.amount, 0))}
              </Text>
              <Text style={{ color: "#888", fontSize: 9, marginTop: 4 }}>Graph 📊</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setCurrentView('net_chart')} style={[s.statCard, { borderColor: "#007AFF", marginHorizontal: 3, backgroundColor: "#1A1C24", padding: 12 }]}>
              <Text style={s.statLabel}>NET</Text>
              <Text style={[s.statVal, { color: "#007AFF", fontSize: 16 }]} numberOfLines={1}>
                {(() => {
                  const s = transactions.filter(t => t.type === "debit" && matchesFilter(t.timestamp, timeFilter)).reduce((sum, t) => sum + t.amount, 0);
                  const i = transactions.filter(t => t.type === "credit" && matchesFilter(t.timestamp, timeFilter)).reduce((sum, t) => sum + t.amount, 0);
                  return fmt(i - s);
                })()}
              </Text>
              <Text style={{ color: "#888", fontSize: 9, marginTop: 4 }}>Graph 📊</Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* 📊 Smart Insights Card */}
        <View style={s.section}>
          <Text style={s.sectionTitle}>Smart Insights</Text>
          <View style={{ backgroundColor: "#111", padding: 12, borderRadius: 12 }}>
            <Text style={{ color: "#0f0", marginBottom: 4 }}>
              💰 Spent Today: {fmt(insights.todaySpend || 0)}
            </Text>
            <Text style={{ color: "#888", marginBottom: 4 }}>
              📉 Change: {insights.changePercent || 0}%
            </Text>
            <Text style={{ color: "#FFD700", marginBottom: 4 }}>
              🍔 Top Category: {insights.topCategory || "None"}
            </Text>
            {insights.unusual && (
              <Text style={{ color: "#FF3B30", fontWeight: "bold", marginBottom: 4 }}>
                ⚠️ Unusual: {fmt(insights.unusual.amount)} ({insights.unusual.category})
              </Text>
            )}
            
            {insights.subscriptions && insights.subscriptions.length > 0 && (
              <View style={{ marginTop: 8, borderTopWidth: 1, borderTopColor: "#2A2A2A", paddingTop: 8 }}>
                <Text style={{ color: "#FFC107", fontWeight: "bold", fontSize: 13, marginBottom: 6 }}>⏳ Recurring Subscriptions</Text>
                {insights.subscriptions.map((sub: any, i: number) => (
                  <View key={i} style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 4, backgroundColor: "#1A1C24", padding: 8, borderRadius: 6, borderWidth: 1, borderColor: "#222" }}>
                    <Text style={{ color: "#DDD", fontSize: 12, fontWeight: "600" }}>📱 {sub.merchant}</Text>
                    <View style={{ alignItems: "flex-end" }}>
                      <Text style={{ color: "#69F0AE", fontSize: 12, fontWeight: "bold" }}>{fmt(sub.amount)}</Text>
                      <Text style={{ color: "#888", fontSize: 9 }}>{sub.interval} (x{sub.count})</Text>
                    </View>
                  </View>
                ))}
              </View>
            )}
          </View>
        </View>

        {/* 📊 Analytics Dashboard */}
        {/*
        {(hasDaily || hasCategories) && (
          <View style={s.section}>
            <Text style={s.sectionTitle}>📊 Analytics Dashboard</Text>
          </View>
        )}
        */}

        {/* Category Spending */}
        {Object.keys(catSpend).length > 0 && (
          <View style={s.section}>
            <Text style={s.sectionTitle}>Spending by Category</Text>
            <View style={s.catRow}>
              {Object.entries(catSpend)
                .sort((a, b) => b[1] - a[1])
                .map(([cat, amt]) => (
                  <View key={cat} style={s.catChip}>
                    <Text style={s.catIcon}>{CATEGORY_ICONS[cat] || "💸"}</Text>
                    <Text style={s.catName}>{cat}</Text>
                    <Text style={s.catAmt}>{fmt(amt)}</Text>
                  </View>
                ))}
            </View>
          </View>
        )}

        {/* Bank Accounts */}
        {accounts.length > 0 && (
          <View style={s.section}>
            <Text style={s.sectionTitle}>Bank Accounts</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 12, paddingBottom: 10 }}>
              {accounts.map((acc: any, i: number) => {
                const key = acc.key || (acc.bank + "_" + (acc.account || "XXXX"));
                const min = minSettings[key] || 0;
                const isLow = min > 0 && acc.balance < min;
                const isSelected = selectedAccounts.includes(key);

                return (
                  <TouchableOpacity
                    key={key}
                    onPress={() => {
                      if (isSelected) { setSelectedAccounts(prev => prev.filter(k => k !== key)); }
                      else { setSelectedAccounts(prev => [...prev, key]); }
                    }}
                    style={[
                      s.accountCard, 
                      { flexDirection: "column", alignItems: "stretch", width: 220, marginBottom: 0, padding: 18 }, 
                      isLow ? { borderColor: "#FF3B30", borderWidth: 2 } : isSelected ? { borderColor: "#007AFF", borderWidth: 2 } : { borderColor: "#2A2A2A", borderWidth: 1 }
                    ]}
                  >
                    <View style={{ width: "100%" }}>
                      <View>
                        <TouchableOpacity 
                          onPress={() => {
                            const current = accTypes[key] || "Savings";
                            const next = current === "Savings" ? "Current" : current === "Current" ? "Salary" : "Savings";
                            saveAccType(key, next);
                          }}
                        >
                          <Text style={[s.accBank, { fontSize: 17 }]} numberOfLines={1}>
                            {acc.bank || "Bank"} ({accTypes[key] || "Savings"})
                          </Text>
                        </TouchableOpacity>
                        <Text style={[s.accNum, { fontSize: 13, marginTop: 4 }]}>****{acc.account || "XXXX"}</Text>
                      </View>
                      <View style={{ marginTop: 12 }}>
                        <Text style={{ color: "#888", fontSize: 11, marginBottom: 2 }}>Balance</Text>
                        <Text style={[s.accBal, acc.balance < acc.minBalance && { color: "#FF3B30" }, { fontSize: 22 }]} numberOfLines={1}>
                          {fmt(acc.balance)}
                        </Text>
                        {acc.minBalance > 0 ? (
                          <Text style={{ color: "#888", fontSize: 11, marginTop: 4 }}>
                            Min: {fmt(acc.minBalance)}
                          </Text>
                        ) : (
                          <Text style={{ color: "#007AFF", fontSize: 14, marginTop: 4, fontWeight: "600" }}>
                            🔔 Tap to set Alert
                          </Text>
                        )}
                        {acc.minBalance > 0 && acc.balance < acc.minBalance && (
                          <Text style={{ color: "#FF3B30", fontSize: 11, fontWeight: "bold", marginTop: 4 }}>
                            🚨 Low Balance
                          </Text>
                        )}
                      </View>
                    </View>

                    {isSelected && (
                      <View style={{ marginTop: 12, borderTopWidth: 1, borderTopColor: "#2A2A2A", paddingTop: 12, width: "100%" }}>
                        <Text style={{ color: "#888", fontSize: 13, marginBottom: 6, fontWeight: "bold" }}>🚨 Set Alert</Text>
                        <View style={{ flexDirection: "column", gap: 6, width: "100%" }}>
                          <TextInput
                            placeholder="Threshold"
                            placeholderTextColor="#444"
                            keyboardType="numeric"
                            value={inputVals[acc.key] ?? ""}
                            onChangeText={(txt) => setInputVals({ ...inputVals, [acc.key]: txt })}
                            style={{ backgroundColor: "#1A1C24", color: "#69F0AE", padding: 8, borderRadius: 8, fontSize: 12, borderWidth: 1, borderColor: "#2A3B50" }}
                          />
                          <TouchableOpacity
                            style={{ backgroundColor: "#1A251A", paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: "#204220", alignItems: "center" }}
                            onPress={() => {
                              const val = Number(inputVals[acc.key] || "");
                              if (isNaN(val) || val < 0) { Alert.alert("Enter valid amount"); return; }
                              saveMinBalance(acc.key, val);
                              Keyboard.dismiss();
                              Alert.alert("✅ Saved", `Min balance set to ₹${val}`);
                              setInputVals(prev => ({ ...prev, [acc.key]: "" }));
                            }}
                          >
                            <Text style={{ color: "#69F0AE", fontWeight: "bold", fontSize: 11 }}>SAVE</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    )}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
          </View>
        )}

        {/* Transactions */}
        <View style={s.section}>
          {/* 🔍 Search Bar */}
          <View style={{ backgroundColor: "#14151C", borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, flexDirection: "row", alignItems: "center", marginBottom: 15, borderWidth: 1, borderColor: "#223" }}>
            <Text style={{ marginRight: 8, fontSize: 13 }}>🔍</Text>
            <TextInput 
              placeholder="Search merchants, categories, or banks..." 
              placeholderTextColor="#555" 
              value={searchQuery} 
              onChangeText={setSearchQuery} 
              style={{ flex: 1, color: "#FFF", fontSize: 12, padding: 0 }} 
            />
            {searchQuery.length > 0 && (
              <TouchableOpacity onPress={() => setSearchQuery("")}>
                <Text style={{ color: "#AAA", fontSize: 11, marginLeft: 6 }}>✕</Text>
              </TouchableOpacity>
            )}
          </View>

          <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <Text style={[s.sectionTitle, { marginBottom: 0, marginTop: 0 }]}>
              Recent Transactions
            </Text>
            <View style={{ flexDirection: "row", gap: 6 }}>
              <TouchableOpacity onPress={exportToPDF} style={{ backgroundColor: "#1A1C24", paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20, borderWidth: 1, borderColor: "#223" }}>
                <Text style={{ color: "#FF3B30", fontSize: 11, fontWeight: "bold" }}>📄 PDF</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setAllTxnsModal(true)} style={{ backgroundColor: "#1A1C24", paddingHorizontal: 10, paddingVertical: 6, borderRadius: 20, borderWidth: 1, borderColor: "#223" }}>
                <Text style={{ color: "#AAA", fontSize: 11, fontWeight: "bold" }}>View All</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setManualModal(true)} style={{ backgroundColor: "#007AFF", paddingHorizontal: 10, paddingVertical: 6, borderRadius: 20 }}>
                <Text style={{ color: "white", fontSize: 11, fontWeight: "bold" }}>+ Add</Text>
              </TouchableOpacity>
            </View>
          </View>

          {filteredTransactions.length === 0 && (
            <Text style={s.empty}>
              {scanning ? "Building your ledger from SMS history…" : "No transactions found."}
            </Text>
          )}

          {(() => {
            const grouped = getGroupedTxns(filteredTransactions.slice(0, 5));
            return Object.entries(grouped).map(([label, list]) => (
              <View key={label} style={{ marginBottom: 12 }}>
                <Text style={{ color: "#007AFF", fontSize: 13, fontWeight: "bold", marginBottom: 8, marginTop: 4, textTransform: "uppercase", letterSpacing: 0.5 }}>{label}</Text>
                {list.map(t => renderTxnCard(t))}
              </View>
            ));
          })()}

          {filteredTransactions.length > 5 && (
            <TouchableOpacity 
              onPress={() => setAllTxnsModal(true)} 
              style={{ 
                backgroundColor: "#171821", 
                paddingVertical: 12, 
                borderRadius: 12, 
                borderWidth: 1, 
                borderColor: "#223", 
                alignItems: "center", 
                marginTop: 8 
              }}
            >
              <Text style={{ color: "#007AFF", fontWeight: "bold", fontSize: 13 }}>View All {filteredTransactions.length} Transactions ➡️</Text>
            </TouchableOpacity>
          )}
        </View>


        {/* 🎯 Envelope Budgets */}
        {Object.keys(budgets).length > 0 ? (
          <View style={s.section}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
               <Text style={s.sectionTitle}>Envelope Budgets</Text>
               <TouchableOpacity onPress={() => setBudgetModal(true)}>
                  <Text style={{ color: "#007AFF", fontSize: 13, fontWeight: "600" }}>Manage 🎯</Text>
               </TouchableOpacity>
            </View>
            <View style={{ backgroundColor: "#171821", borderRadius: 12, padding: 14 }}>
               {Object.entries(budgets).map(([cat, limit]) => {
                  const spent = catSpend[cat] || 0;
                  const ratio = Math.min(spent / limit, 1);
                  const color = ratio > 0.9 ? "#FF5252" : ratio > 0.7 ? "#FFC107" : "#69F0AE";
                  return (
                     <View key={cat} style={{ marginBottom: 12 }}>
                        <View style={{ flexDirection: "row", justifyContent: "space-between", marginBottom: 5 }}>
                           <Text style={{ color: "#FFF", fontSize: 13 }}>{CATEGORY_ICONS[cat] || "💸"} {cat}</Text>
                           <Text style={{ color: "#888", fontSize: 12 }}>{fmt(spent)} / {fmt(limit)}</Text>
                        </View>
                        <View style={{ height: 6, backgroundColor: "#22232E", borderRadius: 3, overflow: "hidden" }}>
                           <View style={{ width: `${ratio * 100}%`, height: "100%", backgroundColor: color }} />
                        </View>
                     </View>
                  );
               })}
            </View>
          </View>
        ) : (
          <View style={s.section}>
             <TouchableOpacity onPress={() => setBudgetModal(true)} style={{ backgroundColor: "#171821", padding: 14, borderRadius: 12, alignItems: "center", borderWidth: 1, borderColor: "#222" }}>
                <Text style={{ color: "#007AFF", fontWeight: "bold" }}>🎯 Setup Category Budgets</Text>
             </TouchableOpacity>
          </View>
        )}

        </View>
        </TouchableWithoutFeedback>
        </ScrollView>

        {/* Budget Management Modal */}
        <Modal visible={budgetModal} transparent animationType="slide">
          <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.85)", justifyContent: "center", padding: 20 }}>
            <View style={{ backgroundColor: "#1A1A1A", borderRadius: 16, padding: 20, borderWidth: 1, borderColor: "#223" }}>
              <Text style={{ color: "#FFF", fontSize: 18, fontWeight: "bold", marginBottom: 6 }}>🎯 Set Category Budgets</Text>
              <Text style={{ color: "#888", fontSize: 13, marginBottom: 16 }}>Control limit variables for spending tags</Text>

              <ScrollView style={{ maxHeight: 300 }} showsVerticalScrollIndicator={false}>
                 {Object.keys(CATEGORY_ICONS).map((cat) => (
                    <View key={cat} style={{ marginBottom: 12 }}>
                       <Text style={{ color: "#AAA", fontSize: 12, marginBottom: 4 }}>{CATEGORY_ICONS[cat]} {cat} Limit (₹)</Text>
                       <TextInput 
                         style={{ backgroundColor: "#0C0D12", padding: 10, borderWidth: 1, borderColor: "#223", borderRadius: 10, color: "#69F0AE", fontSize: 14 }} 
                         placeholder="e.g. 3000" 
                         placeholderTextColor="#444" 
                         keyboardType="numeric"
                         value={budgetInputs[cat] ?? (budgets[cat]?.toString() || "")} 
                         onChangeText={(txt) => setBudgetInputs({ ...budgetInputs, [cat]: txt })} 
                       />
                    </View>
                 ))}
              </ScrollView>

              <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 24, gap: 12 }}>
                 <TouchableOpacity onPress={() => setBudgetModal(false)} style={{ flex: 1, backgroundColor: "#222", paddingVertical: 12, borderRadius: 10, alignItems: "center", borderWidth: 1, borderColor: "#333" }}>
                    <Text style={{ color: "#AAA", fontWeight: "bold" }}>Cancel</Text>
                 </TouchableOpacity>
                 <TouchableOpacity 
                   onPress={async () => {
                     const updated = { ...budgets };
                     for (const cat in budgetInputs) {
                        const val = parseFloat(budgetInputs[cat]);
                        if (!isNaN(val) && val >= 0) { updated[cat] = val; }
                     }
                     setBudgets(updated);
                     await AsyncStorage.setItem("BUDGETS_SETTINGS_V1", JSON.stringify(updated));
                     setBudgetModal(false);
                   }} 
                   style={{ flex: 1, backgroundColor: "#007AFF", paddingVertical: 12, borderRadius: 10, alignItems: "center" }}
                 >
                    <Text style={{ color: "#FFF", fontWeight: "bold" }}>Save Budgets</Text>
                 </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* Budget Management Modal */}
        <Modal visible={budgetModal} transparent animationType="slide">
          <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.85)", justifyContent: "center", padding: 20 }}>
            <View style={{ backgroundColor: "#1A1A1A", borderRadius: 16, padding: 20, borderWidth: 1, borderColor: "#223" }}>
              <Text style={{ color: "#FFF", fontSize: 18, fontWeight: "bold", marginBottom: 6 }}>🎯 Set Category Budgets</Text>
              <Text style={{ color: "#888", fontSize: 13, marginBottom: 16 }}>Control limit variables for spending tags</Text>

              <ScrollView style={{ maxHeight: 300 }} showsVerticalScrollIndicator={false}>
                 {Object.keys(CATEGORY_ICONS).map((cat) => (
                    <View key={cat} style={{ marginBottom: 12 }}>
                       <Text style={{ color: "#AAA", fontSize: 12, marginBottom: 4 }}>{CATEGORY_ICONS[cat]} {cat} Limit (₹)</Text>
                       <TextInput 
                         style={{ backgroundColor: "#0C0D12", padding: 10, borderWidth: 1, borderColor: "#223", borderRadius: 10, color: "#69F0AE", fontSize: 14 }} 
                         placeholder="e.g. 3000" 
                         placeholderTextColor="#444" 
                         keyboardType="numeric"
                         value={budgetInputs[cat] ?? (budgets[cat]?.toString() || "")} 
                         onChangeText={(txt) => setBudgetInputs({ ...budgetInputs, [cat]: txt })} 
                       />
                    </View>
                 ))}
              </ScrollView>

              <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 24, gap: 12 }}>
                 <TouchableOpacity onPress={() => setBudgetModal(false)} style={{ flex: 1, backgroundColor: "#222", paddingVertical: 12, borderRadius: 10, alignItems: "center", borderWidth: 1, borderColor: "#333" }}>
                    <Text style={{ color: "#AAA", fontWeight: "bold" }}>Cancel</Text>
                 </TouchableOpacity>
                 <TouchableOpacity 
                   onPress={async () => {
                     const updated = { ...budgets };
                     for (const cat in budgetInputs) {
                        const val = parseFloat(budgetInputs[cat]);
                        if (!isNaN(val) && val >= 0) { updated[cat] = val; }
                     }
                     setBudgets(updated);
                     await AsyncStorage.setItem("BUDGETS_SETTINGS_V1", JSON.stringify(updated));
                     setBudgetModal(false);
                   }} 
                   style={{ flex: 1, backgroundColor: "#007AFF", paddingVertical: 12, borderRadius: 10, alignItems: "center" }}
                 >
                    <Text style={{ color: "#FFF", fontWeight: "bold" }}>Save Budgets</Text>
                 </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

        {/* Manual Add Modal */}
        <Modal visible={manualModal} transparent animationType="slide">
          <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.8)", justifyContent: "center", padding: 20 }}>
            <View style={{ backgroundColor: "#1A1A1A", borderRadius: 16, padding: 20 }}>
              <Text style={{ color: "#FFF", fontSize: 18, fontWeight: "bold", marginBottom: 16 }}>Add Manual Transaction</Text>

              <TextInput style={s.input} placeholder="Amount (₹)" placeholderTextColor="#666" keyboardType="numeric" value={manualAmount} onChangeText={setManualAmount} />

              <View style={{ flexDirection: "row", gap: 10, marginBottom: 12 }}>
                <TouchableOpacity style={[s.typeBtn, manualType === "debit" && s.typeBtnActiveDeb]} onPress={() => setManualType("debit")}>
                  <Text style={{ color: "#FFF" }}>Debit</Text>
                </TouchableOpacity>
                <TouchableOpacity style={[s.typeBtn, manualType === "credit" && s.typeBtnActiveCred]} onPress={() => setManualType("credit")}>
                  <Text style={{ color: "#FFF" }}>Credit</Text>
                </TouchableOpacity>
              </View>

              <TextInput style={s.input} placeholder="Bank Name (e.g. HDFC/Cash)" placeholderTextColor="#666" value={manualBank} onChangeText={setManualBank} />
              <TextInput style={s.input} placeholder="Account Info (e.g. 1234)" placeholderTextColor="#666" value={manualAccount} onChangeText={setManualAccount} />

              <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 20 }}>
                <Button title="Cancel" color="#555" onPress={() => setManualModal(false)} />
                <Button title="Save Transaction" color="#007AFF" onPress={addManualTransaction} />
              </View>
            </View>
          </View>
        </Modal>

        {/* Custom Date Range Picker Modal */}
        <Modal visible={customModal} transparent animationType="fade">
          <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.85)", justifyContent: "center", padding: 25 }}>
            <View style={{ backgroundColor: "#14151C", borderRadius: 16, padding: 20, borderWidth: 1, borderColor: "#223" }}>
              <Text style={{ color: "#FFF", fontSize: 18, fontWeight: "bold", marginBottom: 6 }}>View Specific Date Range</Text>
              <Text style={{ color: "#888", fontSize: 13, marginBottom: 16 }}>Check metrics between two date nodes accurately</Text>

              <Text style={{ color: "#AAA", fontSize: 12, marginBottom: 6 }}>From Date (DD/MM/YYYY)</Text>
              <TextInput 
                style={[s.input, { backgroundColor: "#0C0D12", padding: 12, borderWidth: 1, borderColor: "#223", borderRadius: 10, color: "#FFF", fontSize: 14, marginBottom: 12 }]} 
                placeholder="01/03/2026" 
                placeholderTextColor="#444" 
                value={customStartInput} 
                onChangeText={setCustomStartInput} 
              />

              <Text style={{ color: "#AAA", fontSize: 12, marginBottom: 6 }}>To Date (DD/MM/YYYY)</Text>
              <TextInput 
                style={[s.input, { backgroundColor: "#0C0D12", padding: 12, borderWidth: 1, borderColor: "#223", borderRadius: 10, color: "#FFF", fontSize: 14 }]} 
                placeholder="21/03/2026" 
                placeholderTextColor="#444" 
                value={customEndInput} 
                onChangeText={setCustomEndInput} 
              />

              <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 24, gap: 12 }}>
                <TouchableOpacity 
                  onPress={() => { setCustomModal(false); setCustomStartInput(""); setCustomEndInput(""); }} 
                  style={{ flex: 1, backgroundColor: "#1A1A1A", paddingVertical: 12, borderRadius: 10, alignItems: "center", borderWidth: 1, borderColor: "#333" }}
                >
                  <Text style={{ color: "#AAA", fontWeight: "bold" }}>Cancel</Text>
                </TouchableOpacity>
                <TouchableOpacity 
                  onPress={() => {
                    const regex = /^\d{2}\/\d{2}\/\d{4}$/;
                    if (!regex.test(customStartInput) || !regex.test(customEndInput)) { Alert.alert("Format Error", "Enter valid dates as DD/MM/YYYY"); return; }
                    const start = parseDate(customStartInput);
                    const end = parseDate(customEndInput);
                    if (start && end && start > end) { Alert.alert("Invalid Range", "Start Date cannot exceed End Date"); return; }
                    setStartDate(customStartInput);
                    setEndDate(customEndInput);
                    setTimeFilter('custom');
                    setCustomModal(false);
                    setCustomStartInput("");
                    setCustomEndInput("");
                  }} 
                  style={{ flex: 1, backgroundColor: "#007AFF", paddingVertical: 12, borderRadius: 10, alignItems: "center" }}
                >
                  <Text style={{ color: "#FFF", fontWeight: "bold" }}>Apply Filter</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>












        {/* All Transactions Modal */}
        <Modal visible={allTxnsModal} transparent animationType="slide">
          <SafeAreaView style={[s.container, { flex: 1 }]}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", padding: 16, paddingTop: 20 }}>
              <Text style={{ color: "#FFF", fontSize: 20, fontWeight: "bold" }}>All Transactions</Text>
              <TouchableOpacity onPress={() => setAllTxnsModal(false)} style={{ backgroundColor: "#1A1C24", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: "#223" }}>
                <Text style={{ color: "#007AFF", fontWeight: "bold" }}>Close ✅</Text>
              </TouchableOpacity>
            </View>

            {/* Selected filter summary */}
            <Text style={{ color: "#888", fontSize: 12, paddingHorizontal: 16, marginBottom: 8 }}>
              {selectedAccounts.length === 0 ? "🌍 All Accounts" : `🏦 ${selectedAccounts.length} Account(s) Selected`}  ·  {timeFilter === 'all' ? 'All Time' : timeFilter === 'this_week' ? 'This Week' : timeFilter.charAt(0).toUpperCase() + timeFilter.slice(1)}
            </Text>

            {/* 🏦 Bank Filter Pills */}
            <View style={{ maxHeight: 50, marginBottom: 10 }}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 16, alignItems: "center" }}>
              <TouchableOpacity
                onPress={() => setSelectedAccounts([])}
                style={[{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1 }, selectedAccounts.length === 0 ? { backgroundColor: "#007AFF", borderColor: "#007AFF" } : { backgroundColor: "#1A1C24", borderColor: "#2A2A2A" }]}
              >
                <Text style={{ color: selectedAccounts.length === 0 ? "#FFF" : "#888", fontSize: 12, fontWeight: "bold" }}>🌍 All Accounts</Text>
              </TouchableOpacity>
              {accounts.map((acc: any) => {
                const key = acc.key || (acc.bank + "_" + (acc.account || "XXXX"));
                const isSel = selectedAccounts.includes(key);
                return (
                  <TouchableOpacity
                    key={key}
                    onPress={() => {
                      if (isSel) { setSelectedAccounts(prev => prev.filter(k => k !== key)); }
                      else { setSelectedAccounts(prev => [...prev, key]); }
                    }}
                    style={[{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1 }, isSel ? { backgroundColor: "#007AFF", borderColor: "#007AFF" } : { backgroundColor: "#1A1C24", borderColor: "#2A2A2A" }]}
                  >
                    <Text style={{ color: isSel ? "#FFF" : "#AAA", fontSize: 12, fontWeight: "bold" }}>
                      {acc.bank} • ****{acc.account || "XXXX"} • {accTypes[key] || "Savings"}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            </View>

            {/* ⏰ Time Filter Pills */}
            <View style={{ maxHeight: 50, marginBottom: 12 }}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 16, alignItems: "center" }}>
              {(['all', 'today', 'yesterday', 'this_week', 'month', 'year', 'custom']).map((f: string) => {
                const monthName = new Date().toLocaleDateString("en-IN", { month: "long" });
                const label = f === 'all' ? 'All Time' : f === 'this_week' ? 'This Week' : f === 'custom' ? (startDate && endDate ? `${startDate.substring(0,5)}-${endDate.substring(0,5)}` : 'Custom') : f === 'month' ? monthName : f.charAt(0).toUpperCase() + f.slice(1);
                const active = timeFilter === f;
                return (
                  <TouchableOpacity
                    key={f}
                    onPress={() => { if (f === 'custom') { setCustomModal(true); } else { setTimeFilter(f as any); setStartDate(null); setEndDate(null); } }}
                    style={{ backgroundColor: active ? "#007AFF" : "#1A1C24", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: active ? "#007AFF" : "#2A2A2A" }}
                  >
                    <Text style={{ color: active ? "#FFF" : "#AAA", fontSize: 12, fontWeight: "bold" }}>{label}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>
            </View>

            <Text style={{ color: "#666", fontSize: 12, paddingHorizontal: 16, marginBottom: 8 }}>
              Showing {filteredTransactions.length} transaction(s)
            </Text>

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 30 }}>
              {filteredTransactions.length === 0
                ? <Text style={s.empty}>No transactions found with the active filters.</Text>
                : (() => {
                    const grouped = getGroupedTxns(filteredTransactions);
                    return Object.entries(grouped).map(([label, list]) => (
                      <View key={label} style={{ marginBottom: 16 }}>
                        <Text style={{ color: "#007AFF", fontSize: 14, fontWeight: "bold", marginBottom: 10, marginTop: 4, textTransform: "uppercase", letterSpacing: 0.5 }}>{label}</Text>
                        {list.map(t => renderTxnCard(t))}
                      </View>
                    ));
                  })()
              }
            </ScrollView>
          </SafeAreaView>
        </Modal>

    </SafeAreaView>

  );
}

const s = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#0B0C10" },
  header: { paddingHorizontal: 20, paddingTop: 48, paddingBottom: 14, backgroundColor: "#14151F" },
  headerTitle: { color: "#FFF", fontSize: 26, fontWeight: "bold" },
  headerSub: { color: "#AAA", fontSize: 13, marginTop: 2, marginBottom: 10 },
  scanBadge: { color: "#FFC107", fontSize: 13, fontWeight: "bold" },
  statusRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 },
  statusChip: { borderWidth: 1, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4 },
  statusText: { color: "#AAA", fontSize: 12 },
  row: { flexDirection: "row", margin: 16 },
  statCard: { flex: 1, backgroundColor: "#171821", borderRadius: 14, padding: 16, borderWidth: 1, marginHorizontal: 6 },
  statLabel: { color: "#888", fontSize: 12, fontWeight: "bold", marginBottom: 6 },
  statVal: { fontSize: 22, fontWeight: "bold" },
  section: { marginHorizontal: 16, marginBottom: 4 },
  sectionTitle: { color: "#FFF", fontSize: 18, fontWeight: "bold", marginBottom: 10, marginTop: 10 },
  subTitle: { color: "#AAA", fontSize: 13, marginTop: 10, marginBottom: 6 },
  catRow: { flexDirection: "row", flexWrap: "wrap" },
  catChip: { backgroundColor: "#171821", borderRadius: 10, padding: 10, alignItems: "center", minWidth: 90, marginRight: 8, marginBottom: 8 },
  catIcon: { fontSize: 22, marginBottom: 4 },
  catName: { color: "#AAA", fontSize: 12 },
  catAmt: { color: "#FFF", fontSize: 14, fontWeight: "bold", marginTop: 2 },
  accountCard: { backgroundColor: "#171821", borderRadius: 12, padding: 16, marginBottom: 8, flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  accBank: { color: "#FFF", fontSize: 18, fontWeight: "bold" },
  accNum: { color: "#AAA", fontSize: 13, marginTop: 2 },
  accTxnCount: { color: "#888", fontSize: 12, marginTop: 2 },
  accBal: { color: "#69F0AE", fontSize: 24, fontWeight: "bold" },
  txnCard: { backgroundColor: "#171821", borderRadius: 12, padding: 14, marginBottom: 8, borderLeftWidth: 3 },
  txnRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 4 },
  txnAmt: { color: "#FFF", fontSize: 16, fontWeight: "bold" },
  txnRight: { alignItems: "flex-end" },
  txnCat: { color: "#AAA", fontSize: 13 },
  txnSource: { color: "#888", fontSize: 11, marginTop: 2 },
  txnBank: { color: "#6FA3FF", fontSize: 13 },
  txnBal: { color: "#AAA", fontSize: 12 },
  txnMerchant: { color: "#FFC107", fontSize: 13, marginTop: 2 },
  txnRef: { color: "#AAA", fontSize: 11, marginTop: 2 },
  txnDate: { color: "#888", fontSize: 12, marginTop: 4 },

  logBox: { backgroundColor: "#0B0C10", borderRadius: 8, padding: 12, minHeight: 80 },
  logText: { color: "#00CC44", fontSize: 10, fontFamily: "monospace", marginBottom: 3 },

  input: { backgroundColor: "#22232E", color: "#FFF", borderRadius: 8, padding: 12, marginBottom: 12 },
  typeBtn: { flex: 1, padding: 12, alignItems: "center", borderRadius: 8, backgroundColor: "#171821" },
  typeBtnActiveDeb: { backgroundColor: "#FF5252" },
  typeBtnActiveCred: { backgroundColor: "#4CAF50" },
  empty: { color: "#AAA", textAlign: "center", marginTop: 24, lineHeight: 22 },
});
