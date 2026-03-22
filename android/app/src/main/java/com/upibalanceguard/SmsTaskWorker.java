package com.upibalanceguard;

import android.content.Context;
import android.content.Intent;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

public class SmsTaskWorker extends Worker {
    private static final String TAG = "SmsTaskWorker";

    public SmsTaskWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        String sender = getInputData().getString("sender");
        String message = getInputData().getString("message");
        if (sender == null) sender = "Unknown";
        if (message == null) message = "";

        // BANK RECOGNITION (Fallback Check for Logs)
        String bankCode = sender.contains("-") ? sender.split("-")[sender.split("-").length - 1].toUpperCase() : sender.toUpperCase();
        
        Log.d(TAG, "------------------------------------------");
        Log.d(TAG, "Incoming SMS Task: from " + sender + " [" + bankCode + "]");
        Log.d(TAG, "Body: " + message);

        boolean isFinancial = message.toLowerCase().contains("debited") || 
                              message.toLowerCase().contains("credited") || 
                              message.toLowerCase().contains("avl bal") || 
                              message.toLowerCase().contains("available balance");

        if (isFinancial) {
            Log.d(TAG, "STATUS: Financial keywords detected. Processing pipeline started.");
        } else {
            Log.d(TAG, "STATUS: No financial keywords detected in native preview.");
        }

        // STAGE: Ensure service is running (Rebirth Layer)
        Intent serviceIntent = new Intent(getApplicationContext(), MonitorService.class);
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
            getApplicationContext().startForegroundService(serviceIntent);
        } else {
            getApplicationContext().startService(serviceIntent);
        }

        // Logic: Pass data to JS (Headless JS could be used here for deeper reliability)
        // For now, the Foreground Service keeps JS alive, and the package's receiver 
        // will still emit its own event. This worker acts as the "Record/Backup" guarantee.
        
        return Result.success();
    }
}
