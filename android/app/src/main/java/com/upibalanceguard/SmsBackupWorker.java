package com.upibalanceguard;

import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import com.facebook.react.ReactInstanceManager;

public class SmsBackupWorker extends Worker {
    private static final String TAG = "SmsBackupWorker";
    // How many recent messages to sweep in each periodic run
    private static final int SWEEP_LIMIT = 200;

    public SmsBackupWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Log.d(TAG, "⏰ Periodic safety scan started — sweeping last " + SWEEP_LIMIT + " messages");
        try {
            Cursor cursor = getApplicationContext().getContentResolver().query(
                    Uri.parse("content://sms/inbox"),
                    new String[]{"address", "body", "date"},
                    null, null, "date DESC"
            );

            if (cursor == null) {
                Log.w(TAG, "SMS cursor is null — no READ_SMS permission?");
                return Result.failure();
            }

            int found = 0;
            int emitted = 0;
            while (cursor.moveToNext() && found < SWEEP_LIMIT) {
                found++;
                String body    = cursor.getString(cursor.getColumnIndexOrThrow("body"));
                String address = cursor.getString(cursor.getColumnIndexOrThrow("address"));
                String date    = cursor.getString(cursor.getColumnIndexOrThrow("date"));

                if (body == null || address == null) continue;

                // Quick lightweight financial check — full parsing happens in JS
                String lower = body.toLowerCase();
                boolean looksFinancial =
                        lower.contains("debited") || lower.contains("credited") ||
                        lower.contains(" dr ") || lower.contains(" cr ") ||
                        lower.contains("avl bal") || lower.contains("balance") ||
                        lower.contains("upi") || lower.contains("neft") ||
                        lower.contains("imps") || lower.contains("paid") ||
                        lower.contains("withdrawn") || lower.contains("salary");

                if (!looksFinancial) continue;

                // Emit event to JS layer — JS will deduplicate via hash
                WritableMap params = Arguments.createMap();
                params.putString("originatingAddress", address);
                params.putString("body", body);
                params.putString("date", date != null ? date : String.valueOf(System.currentTimeMillis()));
                params.putBoolean("isPeriodicScan", true);

                try {
                    MainApplication app = (MainApplication) getApplicationContext();
                    ReactInstanceManager rim = app.getReactNativeHost().getReactInstanceManager();
                    if (rim.getCurrentReactContext() != null) {
                        rim.getCurrentReactContext()
                           .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                           .emit("onSmsReceived", params);
                        emitted++;
                    }
                } catch (Exception e) {
                    Log.w(TAG, "Could not emit to JS (app may be closed): " + e.getMessage());
                }
            }
            cursor.close();

            Log.d(TAG, "✅ Periodic scan done — scanned " + found + ", emitted " + emitted + " to JS");
        } catch (Exception e) {
            Log.e(TAG, "Error during periodic SMS scan: " + e.getMessage());
            return Result.failure();
        }
        return Result.success();
    }
}
