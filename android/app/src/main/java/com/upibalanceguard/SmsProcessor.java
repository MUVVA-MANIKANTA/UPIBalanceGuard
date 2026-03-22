package com.upibalanceguard;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.Data;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;

public class SmsProcessor {
    public static void enqueue(Context context, String sender, String message) {
        Data data = new Data.Builder()
                .putString("sender", sender)
                .putString("message", message)
                .build();

        OneTimeWorkRequest workRequest = new OneTimeWorkRequest.Builder(SmsTaskWorker.class)
                .setInputData(data)
                .build();

        WorkManager.getInstance(context).enqueue(workRequest);
    }
}
