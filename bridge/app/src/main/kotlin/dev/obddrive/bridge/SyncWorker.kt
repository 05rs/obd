package dev.obddrive.bridge

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/** While charging on unmetered Wi-Fi, at most every two hours: open a 20-minute sync window if trips are waiting on a trusted network. */
class SyncWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        val ctx = applicationContext
        if (!SyncService.running && Wifi.trusted(ctx) && TripStore(ctx).waiting > 0) SyncService.startOrNotify(ctx, CHARGING_WINDOW_MIN)
        return Result.success()
    }

    companion object {
        const val CHARGING_WINDOW_MIN = 20
        fun schedule(ctx: Context) {
            val constraints = Constraints.Builder().setRequiredNetworkType(NetworkType.UNMETERED).setRequiresCharging(true).build()
            val req = PeriodicWorkRequestBuilder<SyncWorker>(2, TimeUnit.HOURS).setConstraints(constraints).build()
            WorkManager.getInstance(ctx).enqueueUniquePeriodicWork("trip-sync", ExistingPeriodicWorkPolicy.KEEP, req)
        }
    }
}
