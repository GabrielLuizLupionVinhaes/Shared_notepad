package com.nossobloco.app

import android.os.Build
import android.os.Bundle
import androidx.activity.enableEdgeToEdge

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // A miniatura nos apps recentes não mostra as notas (Android 13 ou mais novo).
    if (Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)
  }
}
