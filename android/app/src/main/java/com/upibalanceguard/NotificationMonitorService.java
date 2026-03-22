package com.upibalanceguard;

import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.util.Log;
import android.os.Bundle;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;

public class NotificationMonitorService extends NotificationListenerService {
    private static final String TAG = "NotificationMonitor";

    // Known UPI / payment app packages
    private static final String[] PAYMENT_PACKAGES = {
        "com.google.android.apps.nbu.paisa.user", // Google Pay
        "com.phonepe.app",                         // PhonePe
        "net.one97.paytm",                         // Paytm
        "org.npci.upi.mom.android.wallet",         // BHIM
        "com.amazon.mShop.android.shopping",       // Amazon Pay
        "com.mobikwik_new",                        // MobiKwik
        "com.freecharge.android",                  // Freecharge
        "com.axis.mobile",                         // Axis Mobile
        "com.sbi.lotusintouch",                    // Yono SBI
        "com.csam.icici.bank.imobile",             // iMobile ICICI
        "com.snapwork.hdfc",                       // HDFC Mobile
        "com.kotak.mahindra.kotak811",             // Kotak 811
    };

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (sbn == null) return;
        String packageName = sbn.getPackageName();
        if (packageName == null) return;

        boolean isPaymentApp = false;
        for (String pkg : PAYMENT_PACKAGES) {
            if (packageName.equals(pkg)) { isPaymentApp = true; break; }
        }
        if (!isPaymentApp) return;

        Bundle extras = sbn.getNotification().extras;
        if (extras == null) return;

        String title = extras.getString("android.title", "");
        String text  = extras.getString("android.text", "");
        if (text == null) text = "";
        if (title == null) title = "";

        // Only forward notifications that look like money movements
        String combined = (title + " " + text).toLowerCase();
        boolean looksFinancial =
                combined.contains("paid") || combined.contains("received") ||
                combined.contains("debited") || combined.contains("credited") ||
                combined.contains("₹") || combined.contains("rs ") || combined.contains("rs.") ||
                combined.contains("sent") || combined.contains("transferred") ||
                combined.contains("payment") || combined.contains("successful");

        if (!looksFinancial) return;

        Log.d(TAG, "💳 Payment notification from " + packageName + ": " + title + " | " + text);

        // Build a synthetic SMS-like body so the JS parser can handle it identically
        String syntheticBody = title + "\n" + text;

        // Emit to JS via SmsProcessor pipeline
        SmsProcessor.enqueue(getApplicationContext(), packageName, syntheticBody);

        // ALSO emit a direct JS event so the live listener in App.tsx can pick it up
        WritableMap params = Arguments.createMap();
        params.putString("originatingAddress", packageName);
        params.putString("body", syntheticBody);
        params.putString("date", String.valueOf(System.currentTimeMillis()));
        params.putBoolean("isNotification", true);

        try {
            MainApplication app = (MainApplication) getApplicationContext();
            var rim = app.getReactNativeHost().getReactInstanceManager();
            if (rim.getCurrentReactContext() != null) {
                rim.getCurrentReactContext()
                   .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                   .emit("onSmsReceived", params);
            }
        } catch (Exception e) {
            Log.w(TAG, "Could not forward notification event to JS: " + e.getMessage());
        }
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification sbn) {
        // Not needed
    }
}
