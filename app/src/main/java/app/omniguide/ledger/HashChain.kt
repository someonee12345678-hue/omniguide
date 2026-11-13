package app.omniguide.ledger

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.security.MessageDigest

/** Rules from docs/specs/Security.json: SHA-256, hex lowercase, 'integrity' excluded, linked by prev_hash. */
object HashChain {
    const val GENESIS_PREV_HASH = "0000000000000000000000000000000000000000000000000000000000000000"
    private const val INTEGRITY = "integrity"

    fun sha256Hex(text: String): String =
        MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    /** Hash of the entry with its 'integrity' block removed. */
    fun hashOf(entry: JsonObject): String =
        sha256Hex(CanonicalJson.encode(JsonObject(entry - INTEGRITY)))

    /** Returns the entry with integrity.hash and integrity.prev_hash filled in. */
    fun seal(entry: JsonObject, prevHash: String): JsonObject {
        val body = JsonObject(entry - INTEGRITY)
        val hash = hashOf(body)
        return JsonObject(body + (INTEGRITY to buildJsonObject {
            put("hash", JsonPrimitive(hash))
            put("prev_hash", JsonPrimitive(prevHash))
        }))
    }

    data class Report(
        val ok: Boolean,
        val checked: Int,
        val firstBadIndex: Int? = null,
        val reason: String? = null,
        /** Hash of the last entry that verified, to resume the chain or pick a checkpoint. */
        val lastGoodHash: String = GENESIS_PREV_HASH,
    )

    /** Checks every entry's own hash and its link to the one before. Stops at the first break. */
    fun verify(entries: List<JsonObject>, startPrevHash: String = GENESIS_PREV_HASH): Report {
        var expectedPrev = startPrevHash
        entries.forEachIndexed { i, e ->
            val integrity = e[INTEGRITY]?.jsonObject
                ?: return Report(false, i, i, "missing integrity block", expectedPrev)
            val stored = integrity["hash"]?.jsonPrimitive?.content
            val prev = integrity["prev_hash"]?.jsonPrimitive?.content
            if (prev != expectedPrev) return Report(false, i, i, "broken link (prev_hash does not match)", expectedPrev)
            if (stored != hashOf(e)) return Report(false, i, i, "content changed (hash does not match)", expectedPrev)
            expectedPrev = stored
        }
        return Report(true, entries.size, lastGoodHash = expectedPrev)
    }
}
