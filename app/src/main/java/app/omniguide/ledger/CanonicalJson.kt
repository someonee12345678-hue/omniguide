package app.omniguide.ledger

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.longOrNull

/**
 * Canonical JSON for hashing (RFC 8785 / JCS, restricted profile):
 *  - object keys sorted, no whitespace
 *  - strings escaped minimally (", \, control characters); other characters raw UTF-8
 *  - numbers must be whole numbers (Long). Fractions are refused, because float
 *    formatting differs between languages and would break cross-agent hashes.
 * The Python reference in tools/ledger_vectors.py produces byte-identical output.
 */
object CanonicalJson {

    fun encode(element: JsonElement): String = StringBuilder().also { write(element, it) }.toString()

    private fun write(e: JsonElement, out: StringBuilder) {
        when (e) {
            is JsonNull -> out.append("null")
            is JsonObject -> {
                out.append('{')
                e.keys.sorted().forEachIndexed { i, k ->
                    if (i > 0) out.append(',')
                    writeString(k, out)
                    out.append(':')
                    write(e.getValue(k), out)
                }
                out.append('}')
            }
            is JsonArray -> {
                out.append('[')
                e.forEachIndexed { i, v ->
                    if (i > 0) out.append(',')
                    write(v, out)
                }
                out.append(']')
            }
            is JsonPrimitive -> when {
                e.isString -> writeString(e.content, out)
                e.booleanOrNull != null -> out.append(e.content)
                e.longOrNull != null -> out.append(e.longOrNull.toString())
                else -> throw IllegalArgumentException("Ledger numbers must be whole numbers, got ${e.content}")
            }
        }
    }

    private fun writeString(s: String, out: StringBuilder) {
        out.append('"')
        for (c in s) {
            when (c) {
                '"' -> out.append("\\\"")
                '\\' -> out.append("\\\\")
                '\b' -> out.append("\\b")
                '\u000C' -> out.append("\\f")
                '\n' -> out.append("\\n")
                '\r' -> out.append("\\r")
                '\t' -> out.append("\\t")
                else -> if (c < ' ') {
                    out.append("\\u").append(c.code.toString(16).padStart(4, '0'))
                } else {
                    out.append(c)
                }
            }
        }
        out.append('"')
    }
}
