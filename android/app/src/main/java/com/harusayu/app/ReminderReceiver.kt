package com.harusayu.app

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import java.util.Calendar

object ReminderScheduler {
    const val PREFS_NAME = "harusayu_reminders_prefs"
    const val KEY_REMINDERS_JSON = "reminders_json"
    const val CHANNEL_ID = "harusayu_daily_reminder"

    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                val ch = NotificationChannel(
                    CHANNEL_ID,
                    "글쓰기 알림",
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "매일 정해진 시간에 하루사유 글쓰기를 알려줍니다."
                }
                nm.createNotificationChannel(ch)
            }
        }
    }

    fun saveAndScheduleAll(context: Context, jsonStr: String) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(KEY_REMINDERS_JSON, jsonStr)
            .apply()
        rescheduleAll(context)
    }

    fun rescheduleAll(context: Context) {
        val am = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        // 기존 등록된 최대 20개 슬롯 알람 취소
        for (i in 0 until 20) {
            val intent = Intent(context, ReminderReceiver::class.java)
            val pi = PendingIntent.getBroadcast(
                context,
                9000 + i,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            am.cancel(pi)
        }

        val jsonStr = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getString(KEY_REMINDERS_JSON, "[]") ?: "[]"

        val arr = try { JSONArray(jsonStr) } catch (_: Exception) { JSONArray() }
        val count = minOf(arr.length(), 20)
        for (i in 0 until count) {
            val obj = arr.optJSONObject(i) ?: continue
            val time = obj.optString("time", "21:30")
            val label = obj.optString("label", "")
            val parts = time.split(":")
            val hour = parts.getOrNull(0)?.toIntOrNull() ?: 21
            val minute = parts.getOrNull(1)?.toIntOrNull() ?: 30

            val cal = Calendar.getInstance().apply {
                set(Calendar.HOUR_OF_DAY, hour)
                set(Calendar.MINUTE, minute)
                set(Calendar.SECOND, 0)
                set(Calendar.MILLISECOND, 0)
                if (timeInMillis <= System.currentTimeMillis()) {
                    add(Calendar.DAY_OF_YEAR, 1)
                }
            }

            val intent = Intent(context, ReminderReceiver::class.java).apply {
                putExtra("reqCode", 9000 + i)
                putExtra("hour", hour)
                putExtra("minute", minute)
                putExtra("label", label)
            }
            val pi = PendingIntent.getBroadcast(
                context,
                9000 + i,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, cal.timeInMillis, pi)
        }
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        ReminderScheduler.ensureChannel(context)
        val reqCode = intent.getIntExtra("reqCode", 9000)
        val label = intent.getStringExtra("label").orEmpty().ifBlank {
            "오늘의 사유를 짧게 적어볼 시간이에요 ✍️"
        }

        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPi = PendingIntent.getActivity(
            context,
            reqCode,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notif = NotificationCompat.Builder(context, ReminderScheduler.CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_edit)
            .setContentTitle("하루사유")
            .setContentText(label)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setContentIntent(contentPi)
            .build()

        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(reqCode, notif)

        // 다음 날 같은 시각으로 자동 재등록
        ReminderScheduler.rescheduleAll(context)
    }
}

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action == Intent.ACTION_BOOT_COMPLETED) {
            ReminderScheduler.rescheduleAll(context)
        }
    }
}
