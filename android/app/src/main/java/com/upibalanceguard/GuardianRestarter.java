package com.upibalanceguard;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;

public class GuardianRestarter extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        // Automatically wake up the service on boot or phone unlock
        Intent serviceIntent = new Intent(context, MonitorService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(serviceIntent);
        } else {
            context.startService(serviceIntent);
        }
    }
}
