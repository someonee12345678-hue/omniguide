package app.omniguide.ledger

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Builds the JSON-LD log entry described in the spec ("Log entry structure"). */
object LedgerEntryBuilder {
    private val LOCAL = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm").withZone(ZoneId.of("America/Vancouver"))

    fun build(
        agent: String,
        kind: String,
        correlationId: String,
        summary: String,
        keywords: List<String> = emptyList(),
        status: String = "green",
        payload: JsonObject? = null,
        now: Instant = Instant.now(),
        entryId: String = Ulid.next(now.toEpochMilli()),
    ): JsonObject {
        require(LedgerKinds.mayWrite(agent, kind)) { "Agent '$agent' may not write '$kind' entries" }
        require(status in setOf("green", "red", "grey")) { "status must be green, red or grey" }
        return buildJsonObject {
            put("@context", JsonPrimitive("https://schema.org"))
            put("@type", JsonPrimitive("Action"))
            put("entry_id", JsonPrimitive(entryId))
            put("correlation_id", JsonPrimitive(correlationId))
            put("timestamp_utc", JsonPrimitive(now.truncatedTo(java.time.temporal.ChronoUnit.SECONDS).toString()))
            put("timestamp_local", JsonPrimitive(LOCAL.format(now) + " America/Vancouver"))
            put("agent", JsonPrimitive(agent))
            put("kind", JsonPrimitive(kind))
            put("status", JsonPrimitive(status))
            put("rag", buildJsonObject {
                put("summary", JsonPrimitive(summary))
                put("keywords", JsonArray(keywords.map { JsonPrimitive(it) as JsonElement }))
            })
            if (payload != null) put("payload", payload)
        }
    }
}
