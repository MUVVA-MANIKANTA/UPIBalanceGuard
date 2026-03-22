# 🛡️ UPIBalanceGuard

[![License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Android-blue.svg)](android/)
[![React Native](https://img.shields.io/badge/Framework-React%20Native-61DAFB.svg?logo=react&logoColor=white)](https://reactnative.dev/)

**UPIBalanceGuard** is a premium-grade Android financial utility designed to monitor UPI transactions, track account balances, and provide actionable smart insights strictly through local device processing. 

By analyzing SMS headers and templates from major Indian banks in real-time or periodically, it ensures your financial footprint remains detailed, categorized, and private.

---

## ✨ Key Features

*   📡 **Real-Time SMS Listening**: Instantly captures transaction alerts to update your dashboard without manual entry.
*   🧠 **Modular Intelligence Engines**:
    *   `ParserEngine`: Highly accurate template matching for bank SMS payloads.
    *   `CategoryEngine`: Automatic classification of expenses (Food, Bills, Shopping, etc.).
    *   `AnomalyEngine`: Flags unusual spikes or unauthorized frequency in transaction streams.
    *   `BalanceEngine`: Maintains a historical reconciled ledger using inferred and absolute balance hints.
*   🔒 **Privacy by Design**: Works **completely offline**. No APIs or remote servers process your SMS logs or transaction details.
*   📁 **CSV Exporting**: Securely share or archive your records instantly directly from headers.
*   ⚙️ **Robust Background Sync**: Integrates native Android components (`SmsBackupWorker`, restarters) to keep syncing consistently alive.

---

## 🏗️ Technical Architecture

*   **Frontend & UX**: React Native + TypeScript for responsive rendering and smart data views.
*   **Background Services**: Android Native Java integrations for high-reliability SMS reception listening and restart guards.
*   **Data Tier**: Performance-tuned parsing mechanics designed to execute within low memory footprints during continuous streams.

---

## 🏃 Getting Started

### Prerequisites

*   [React Native - Environment Setup](https://reactnative.dev/docs/environment-setup) completes up to the "Creating a new application" step.
*   Android SDK correctly populated with appropriate build-tools triggers.

### Installation

1.  **Clone down the repository**
    ```bash
    git clone https://github.com/MUVVA-MANIKANTA/UPIBalanceGuard.git
    cd UPIBalanceGuard
    ```

2.  **Install JavaScript Dependencies**
    ```bash
    npm install
    # OR using Yarn
    yarn install
    ```

### Running the App

1.  **Start the Metro Bundler in terminal 1**:
    ```bash
    npm start
    ```

2.  **Deploy onto your Android Target in terminal 2**:
    ```bash
    npm run android
    ```

---

## 📌 Usage Hints

To get accurate telemetry instantly:
1.  **Allow SMS Permissions**: The system operates purely on SMS triggers. Denying will lock functionality.
2.  **Whitelist Background Processing**: Based on your Android Manufacturer details (MIUI, Samsung), disable aggressive battery optimizations to safeguard the native Listener thread triggers from freezing.

---

## 🤝 Contributions

Feel free to open an issue or submit a pull request for new Bank Templates coverage inside the `parserEngine.ts` node nodes tree.

---

*Developed with focus for Financial Literacy and local privacy setups.*
