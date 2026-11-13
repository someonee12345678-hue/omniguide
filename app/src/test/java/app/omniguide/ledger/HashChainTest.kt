package app.omniguide.ledger

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Vectors come from tools/ledger_vectors.py so the app and the agents hash identically. */
class HashChainTest {

    private val canon1 = """{"agent":"app","entry_id":"01JCX4M8Q2W7Z9K3R5T6Y8B1N0","kind":"app_start","rag":{"keywords":["startup"],"summary":"App started"},"status":"green"}"""
    private val hash1 = "f0a788111aaf6653cdb5c44161ec2f96943cdb629d376925be11f91b5abb2000"
    private val canon2 = """{"agent":"app","entry_id":"01JCX4M8Q2W7Z9K3R5T6Y8B1N1","kind":"stream_event","payload":{"bitrate_kbps":4500,"channel":"CBC News \"Live\"","ok":true},"rag":{"keywords":[],"summary":"Tab\there, new\nline, café ✓"},"status":"grey"}"""
    private val hash2 = "d86defffd344aeae4d5256842b9ca6d04ee3fadb4857b93fded7738888314365"

    private fun obj(s: String) = Json.parseToJsonElement(s).jsonObject

    @Test fun canonicalMatchesPythonReference() {
        // Re-order keys on purpose: canonical form must sort them back.
        val shuffled = """{"status":"green","rag":{"summary":"App started","keywords":["startup"]},"kind":"app_start","entry_id":"01JCX4M8Q2W7Z9K3R5T6Y8B1N0","agent":"app"}"""
        assertEquals(canon1, CanonicalJson.encode(obj(shuffled)))
        assertEquals(canon2, CanonicalJson.encode(obj(canon2)))
    }

    @Test fun hashesMatchPythonReference() {
        assertEquals(hash1, HashChain.hashOf(obj(canon1)))
        assertEquals(hash2, HashChain.hashOf(obj(canon2)))
    }

    private fun chain(): List<JsonObject> {
        val a = HashChain.seal(obj(canon1), HashChain.GENESIS_PREV_HASH)
        val b = HashChain.seal(obj(canon2), hash1)
        return listOf(a, b)
    }

    @Test fun intactChainVerifies() {
        val r = HashChain.verify(chain())
        assertTrue(r.ok)
        assertEquals(2, r.checked)
        assertEquals(hash2, r.lastGoodHash)
    }

    @Test fun editedEntryIsDetected() {
        val c = chain().toMutableList()
        c[1] = JsonObject(c[1] + ("status" to JsonPrimitive("green")))
        val r = HashChain.verify(c)
        assertFalse(r.ok)
        assertEquals(1, r.firstBadIndex)
        assertEquals(hash1, r.lastGoodHash) // recovery restarts from entry 0
    }

    @Test fun deletedEntryIsDetected() {
        val r = HashChain.verify(listOf(chain()[1]))
        assertFalse(r.ok)
        assertEquals(0, r.firstBadIndex)
    }

    @Test fun fractionsAreRefused() {
        val bad = obj("""{"x":1.5}""")
        val thrown = runCatching { CanonicalJson.encode(bad) }.exceptionOrNull()
        assertTrue(thrown is IllegalArgumentException)
    }

    @Test fun ulidIsSortableAndWellFormed() {
        val a = Ulid.next(1_000L)
        val b = Ulid.next(2_000L)
        assertEquals(26, a.length)
        assertTrue(Regex("^[0-9A-HJKMNP-TV-Z]{26}$").matches(a))
        assertTrue(a < b)
    }

    @Test fun agentsCanOnlyWriteTheirOwnKinds() {
        assertTrue(LedgerKinds.mayWrite("muse", LedgerKinds.AUDIT))
        assertFalse(LedgerKinds.mayWrite("muse", LedgerKinds.CODE_CHANGE))
        assertFalse(LedgerKinds.mayWrite("claude", LedgerKinds.STOP))
    }
}
