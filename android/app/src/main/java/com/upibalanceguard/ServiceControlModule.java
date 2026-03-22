package com.upibalanceguard;

import android.content.Intent;
import android.os.Build;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileWriter;
import android.provider.Settings;
import android.text.TextUtils;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import android.database.Cursor;
import android.net.Uri;
import java.util.concurrent.TimeUnit;

public class ServiceControlModule extends ReactContextBaseJavaModule {
    private static final String PERIODIC_SCAN_WORK = "periodic_sms_scan";

    ServiceControlModule(ReactApplicationContext context) {
        super(context);
    }

    @Override
    public String getName() { return "ServiceControl"; }

    // ─── Foreground Monitor Service ───────────────────────────────────────────
    @ReactMethod
    public void startService() {
        Intent serviceIntent = new Intent(getReactApplicationContext(), MonitorService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getReactApplicationContext().startForegroundService(serviceIntent);
        } else {
            getReactApplicationContext().startService(serviceIntent);
        }
    }

    @ReactMethod
    public void stopService() {
        Intent serviceIntent = new Intent(getReactApplicationContext(), MonitorService.class);
        getReactApplicationContext().stopService(serviceIntent);
    }

    // ─── Periodic Safety Scan (WorkManager) ───────────────────────────────────
    /**
     * Schedules a background worker to sweep the last 200 SMS every N hours.
     * Uses KEEP policy so re-calling this is safe (won't double-schedule).
     * @param intervalHours how often to run (minimum 1 for WorkManager)
     */
    @ReactMethod
    public void schedulePeriodicScan(int intervalHours) {
        PeriodicWorkRequest periodicWork = new PeriodicWorkRequest.Builder(
                SmsBackupWorker.class,
                Math.max(1, intervalHours), TimeUnit.HOURS
        ).build();

        WorkManager.getInstance(getReactApplicationContext()).enqueueUniquePeriodicWork(
                PERIODIC_SCAN_WORK,
                ExistingPeriodicWorkPolicy.KEEP,
                periodicWork
        );
    }

    @ReactMethod
    public void cancelPeriodicScan() {
        WorkManager.getInstance(getReactApplicationContext()).cancelUniqueWork(PERIODIC_SCAN_WORK);
    }

    // ─── Check if Notification Access is granted ──────────────────────────────
    @ReactMethod
    public void isNotificationAccessEnabled(Promise promise) {
        String pkgName = getReactApplicationContext().getPackageName();
        String flat = Settings.Secure.getString(
                getReactApplicationContext().getContentResolver(),
                "enabled_notification_listeners"
        );
        boolean enabled = flat != null && flat.contains(pkgName);
        promise.resolve(enabled);
    }

    @ReactMethod
    public void openNotificationAccessSettings() {
        Intent intent = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getReactApplicationContext().startActivity(intent);
    }

    // ─── Historical SMS scan (streaming to JS) ────────────────────────────────
    @ReactMethod
    public void readHistoryMessages() {
        new Thread(() -> {
            try {
                Uri uri = Uri.parse("content://sms/inbox");
                Cursor cursor = getReactApplicationContext().getContentResolver()
                        .query(uri, new String[]{"address","body","date"}, null, null, "date DESC");

                if (cursor == null) return;
                int count = 0;
                while (cursor.moveToNext() && count < 1000) {
                    String body    = cursor.getString(cursor.getColumnIndexOrThrow("body"));
                    String address = cursor.getString(cursor.getColumnIndexOrThrow("address"));
                    String date    = cursor.getString(cursor.getColumnIndexOrThrow("date"));

                    if (body != null && address != null) {
                        WritableMap params = Arguments.createMap();
                        params.putString("originatingAddress", address);
                        params.putString("body", body);
                        params.putString("date", date != null ? date : "0");
                        getReactApplicationContext()
                            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                            .emit("onHistoricalSmsReceived", params);
                    }
                    count++;
                }
                cursor.close();

                // Signal completion
                getReactApplicationContext()
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                    .emit("onHistoryScanComplete", null);
            } catch (Exception e) {
                // Silently ignore — app may not have permission yet
            }
        }).start();
    }

    @ReactMethod
    public void shareCSV(String csvContent) {
        try {
            // 1. Create fully cached CSV file allocation
            File cacheDir = getReactApplicationContext().getCacheDir();
            File file = new File(cacheDir, "Transactions_Ledger.csv");
            
            FileWriter writer = new FileWriter(file);
            writer.append(csvContent);
            writer.flush();
            writer.close();

            // 2. Fetch secure content URI for share sheet intents
            Uri uri = FileProvider.getUriForFile(
                getReactApplicationContext(),
                getReactApplicationContext().getPackageName() + ".fileprovider",
                file
            );

            // 3. Dispatch action intent
            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType("text/csv");
            intent.putExtra(Intent.EXTRA_STREAM, uri); // Pass as file stream binary
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            Intent chooser = Intent.createChooser(intent, "Export Transactions Ledger");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getReactApplicationContext().startActivity(chooser);
        } catch (Exception e) {
            // Prevent arbitrary crash locks
        }
    }

    @ReactMethod
    public void sharePDF(String jsonString) {
        try {
            org.json.JSONArray array = new org.json.JSONArray(jsonString);

            android.graphics.pdf.PdfDocument document = new android.graphics.pdf.PdfDocument();
            int itemIdx = 0;
            int maxRowsPerPage = 28;
            int pageCount = 1;

            while (itemIdx < array.length()) {
                android.graphics.pdf.PdfDocument.PageInfo pageInfo = new android.graphics.pdf.PdfDocument.PageInfo.Builder(595, 842, pageCount).create();
                android.graphics.pdf.PdfDocument.Page page = document.startPage(pageInfo);

                // 💡 1st: Create a Bitmap the EXACT size of A4 canvas 
                android.graphics.Bitmap bitmap = android.graphics.Bitmap.createBitmap(595, 842, android.graphics.Bitmap.Config.ARGB_8888);
                android.graphics.Canvas bitmapCanvas = new android.graphics.Canvas(bitmap);
                
                android.graphics.Paint paint = new android.graphics.Paint();
                paint.setAntiAlias(true);
                paint.setColor(android.graphics.Color.WHITE);
                bitmapCanvas.drawColor(android.graphics.Color.WHITE); // Background

                // 💡 2nd: Draw Visual Template
                paint.setColor(android.graphics.Color.BLACK);
                paint.setTextSize(16);
                paint.setFakeBoldText(true);
                bitmapCanvas.drawText("UPI Balance Guard - Rasterized PDF Statement", 40, 50, paint);

                paint.setTextSize(9);
                paint.setFakeBoldText(false);
                paint.setColor(android.graphics.Color.GRAY);
                bitmapCanvas.drawText("Flattened Imagery Statement to Guard against Word/CSV Extraction Tampering.", 40, 68, paint);

                // Table Grid headers
                paint.setColor(android.graphics.Color.LTGRAY);
                bitmapCanvas.drawLine(35, 85, 560, 85, paint);
                paint.setFakeBoldText(true);
                paint.setColor(android.graphics.Color.BLACK);
                bitmapCanvas.drawText("Date & Time", 30, 100, paint);
                bitmapCanvas.drawText("Bank (Account)", 115, 100, paint); // Widen
                bitmapCanvas.drawText("Type", 235, 100, paint);
                bitmapCanvas.drawText("Amount", 280, 100, paint);
                bitmapCanvas.drawText("Merchant / Category", 350, 100, paint);
                paint.setFakeBoldText(false);
                paint.setColor(android.graphics.Color.LTGRAY);
                bitmapCanvas.drawLine(35, 110, 560, 110, paint);

                int y = 130;
                for (int r = 0; r < maxRowsPerPage && itemIdx < array.length(); r++, itemIdx++) {
                    org.json.JSONObject obj = array.getJSONObject(itemIdx);
                    String date = obj.optString("date", "");
                    String time = obj.optString("time", "");
                    String type = obj.optString("type", "").toUpperCase();
                    double amt  = obj.optDouble("amount", 0.0);
                    String merch = obj.optString("merchant", "-");
                    String cat  = obj.optString("category", "Other");
                    String bank = obj.optString("bank", "Bank");
                    String acc  = obj.optString("account", "XXXX");
                    if (merch.equals("-") || merch.isEmpty()) merch = obj.optString("sender", "-");

                    String bankInfo = bank + " (*" + acc + ")";
                    if (bankInfo.length() > 24) bankInfo = bankInfo.substring(0, 22) + "..";

                    String details = merch + " (" + cat + ")";
                    if (details.length() > 33) details = details.substring(0, 31) + "..";

                    paint.setColor(android.graphics.Color.BLACK);
                    bitmapCanvas.drawText(date + " " + time, 30, y, paint);
                    bitmapCanvas.drawText(bankInfo, 115, y, paint);
                    
                    if (type.equals("CREDIT")) {
                        paint.setColor(android.graphics.Color.rgb(0, 140, 60));
                    } else {
                        paint.setColor(android.graphics.Color.rgb(190, 20, 20));
                    }
                    bitmapCanvas.drawText(type, 235, y, paint);
                    bitmapCanvas.drawText(String.format("₹%.2f", amt), 280, y, paint);

                    paint.setColor(android.graphics.Color.BLACK);
                    bitmapCanvas.drawText(details, 350, y, paint);

                    paint.setColor(android.graphics.Color.rgb(240,240,240));
                    bitmapCanvas.drawLine(35, y + 6, 560, y + 6, paint);
                    y += 24;
                }

                paint.setColor(android.graphics.Color.LTGRAY);
                bitmapCanvas.drawText("Page " + pageCount, 520, 825, paint);

                // 💡 3rd: DRAW BITMAP (Image) inside PDF viewport node page
                page.getCanvas().drawBitmap(bitmap, 0, 0, null);
                document.finishPage(page);
                pageCount++;
                
                bitmap.recycle(); // release native buffer immediately
            }

            File cacheDir = getReactApplicationContext().getCacheDir();
            File file = new File(cacheDir, "Transactions_Statement.pdf");
            java.io.FileOutputStream out = new java.io.FileOutputStream(file);
            document.writeTo(out);
            document.close();
            out.close();

            Uri uri = FileProvider.getUriForFile(getReactApplicationContext(), getReactApplicationContext().getPackageName() + ".fileprovider", file);

            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType("application/pdf");
            intent.putExtra(Intent.EXTRA_STREAM, uri);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);

            Intent chooser = Intent.createChooser(intent, "Export Backup Statement");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getReactApplicationContext().startActivity(chooser);

        } catch (Exception e) {}
    }

    // ─── Required NativeEventEmitter stubs ───────────────────────────────────
    @ReactMethod
    public void addListener(String eventName) {}

    @ReactMethod
    public void removeListeners(Integer count) {}
}
