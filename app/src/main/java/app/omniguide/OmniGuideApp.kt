package app.omniguide

import android.app.Application
import app.omniguide.ledger.Ledger
import app.omniguide.ledger.LedgerDatabase
import app.omniguide.ledger.LedgerKinds
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class OmniGuideApp : Application() {
    /** App-wide background scope: database work never runs on the main thread. */
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    lateinit var ledger: Ledger
        private set

    override fun onCreate() {
        super.onCreate()
        val db = LedgerDatabase.open(this)
        ledger = Ledger(db.ledgerDao(), agent = "app")
        // Recovery (Phase 1, day 4) will run here before the UI starts.
        appScope.launch {
            ledger.append(kind = LedgerKinds.APP_START, summary = "App started", keywords = listOf("startup"))
        }
    }
}
