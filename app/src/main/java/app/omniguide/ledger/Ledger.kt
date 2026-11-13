package app.omniguide.ledger

import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/** Append-only, hash-chained ledger. Every write is sealed with the hash of the entry before it. */
class Ledger(private val dao: LedgerDao, private val agent: String) {
    private val lock = Mutex()
    private var counter = 0

    private fun correlationId(): String {
        val day = LocalDate.now(ZoneId.of("America/Vancouver")).format(DateTimeFormatter.BASIC_ISO_DATE)
        counter += 1
        return "OG-APP-$day-${counter.toString().padStart(3, '0')}"
    }

    suspend fun append(
        kind: String,
        summary: String,
        keywords: List<String> = emptyList(),
        status: String = "green",
        payload: JsonObject? = null,
    ): JsonObject = lock.withLock {
        val prev = dao.last()?.hash ?: HashChain.GENESIS_PREV_HASH
        val entry = LedgerEntryBuilder.build(agent, kind, correlationId(), summary, keywords, status, payload)
        val sealed = HashChain.seal(entry, prev)
        val hash = HashChain.hashOf(sealed)
        dao.insert(
            LedgerRow(
                entryId = entry.getValue("entry_id").jsonPrimitive.content,
                timestampUtc = entry.getValue("timestamp_utc").jsonPrimitive.content,
                agent = agent,
                kind = kind,
                correlationId = entry.getValue("correlation_id").jsonPrimitive.content,
                hash = hash,
                prevHash = prev,
                json = CanonicalJson.encode(sealed),
            )
        )
        sealed
    }

    suspend fun verify(): HashChain.Report =
        HashChain.verify(dao.all().map { Json.parseToJsonElement(it.json).jsonObject })
}
