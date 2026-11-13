package app.omniguide.ledger

/** Entry kinds and who may write them — mirrors docs/specs/Security.json "writers". */
object LedgerKinds {
    const val APP_START = "app_start"
    const val STREAM_EVENT = "stream_event"
    const val CRASH = "crash"
    const val STATE_SNAPSHOT = "state_snapshot"
    const val RECOVERY = "recovery"
    const val CODE_CHANGE = "code_change"
    const val SPEC = "spec"
    const val AUDIT = "audit"
    const val TEST_RESULT = "test_result"
    const val BUILD = "build"
    const val APPROVAL = "approval"
    const val STOP = "stop"

    val writers: Map<String, Set<String>> = mapOf(
        "claude" to setOf(CODE_CHANGE, "decision", "conversation"),
        "gemini" to setOf(SPEC, "conversation"),
        "muse" to setOf(AUDIT, TEST_RESULT),
        "ci" to setOf(BUILD, TEST_RESULT),
        "app" to setOf(APP_START, STREAM_EVENT, CRASH, STATE_SNAPSHOT, RECOVERY),
        "owner" to setOf(APPROVAL, STOP),
    )

    fun mayWrite(agent: String, kind: String): Boolean = writers[agent]?.contains(kind) == true
}
