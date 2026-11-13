package app.omniguide.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import app.omniguide.ledger.Ledger

/**
 * Phase 1 placeholder home screen: proves the app installs, the ledger writes,
 * and the hash chain verifies on a real device. The channel grid replaces it on day 6.
 */
@Composable
fun HomeScreen(ledger: Ledger) {
    var status by remember { mutableStateOf("Checking ledger…") }
    LaunchedEffect(Unit) {
        val report = ledger.verify()
        status = if (report.ok) {
            "Ledger OK — ${report.checked} entries, chain intact"
        } else {
            "Ledger problem at entry ${report.firstBadIndex}: ${report.reason}"
        }
    }
    MaterialTheme {
        Column(
            modifier = Modifier.fillMaxSize().background(Color(0xFF101826)).padding(48.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            Text("OmniGuide", color = Color.White, style = MaterialTheme.typography.displaySmall)
            Text("Phase 1 build", color = Color(0xFFB0BCCF))
            Text(status, color = Color.White)
        }
    }
}
