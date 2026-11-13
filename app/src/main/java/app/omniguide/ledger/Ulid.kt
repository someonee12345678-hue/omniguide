package app.omniguide.ledger

import java.security.SecureRandom

/** ULID: 26 characters, sorts by creation time. */
object Ulid {
    private const val ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    private val random = SecureRandom()

    fun next(timeMillis: Long = System.currentTimeMillis()): String {
        val sb = StringBuilder(26)
        var t = timeMillis
        val time = CharArray(10)
        for (i in 9 downTo 0) {
            time[i] = ALPHABET[(t and 31).toInt()]
            t = t ushr 5
        }
        sb.append(time)
        val bytes = ByteArray(10).also { random.nextBytes(it) }
        // 80 random bits -> 16 base32 characters
        var buffer = 0
        var bits = 0
        for (b in bytes) {
            buffer = (buffer shl 8) or (b.toInt() and 0xFF)
            bits += 8
            while (bits >= 5) {
                sb.append(ALPHABET[(buffer shr (bits - 5)) and 31])
                bits -= 5
            }
        }
        return sb.toString()
    }
}
