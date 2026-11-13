package app.omniguide.ledger

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Index
import androidx.room.Insert
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import net.zetetic.database.sqlcipher.SupportOpenHelperFactory
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@Entity(tableName = "ledger", indices = [Index(value = ["entryId"], unique = true), Index("kind")])
data class LedgerRow(
    @PrimaryKey(autoGenerate = true) val seq: Long = 0,
    val entryId: String,
    val timestampUtc: String,
    val agent: String,
    val kind: String,
    val correlationId: String,
    val hash: String,
    val prevHash: String,
    /** The full sealed entry, canonical JSON. */
    val json: String,
    /** Set once the entry has been uploaded to the Drive ledger. */
    val syncedToDrive: Boolean = false,
)

@Dao
interface LedgerDao {
    @Insert suspend fun insert(row: LedgerRow): Long
    @Query("SELECT * FROM ledger ORDER BY seq ASC") suspend fun all(): List<LedgerRow>
    @Query("SELECT * FROM ledger ORDER BY seq DESC LIMIT 1") suspend fun last(): LedgerRow?
    @Query("SELECT * FROM ledger WHERE kind = :kind ORDER BY seq DESC LIMIT 1") suspend fun lastOfKind(kind: String): LedgerRow?
    @Query("SELECT * FROM ledger WHERE syncedToDrive = 0 ORDER BY seq ASC") suspend fun unsynced(): List<LedgerRow>
    @Query("UPDATE ledger SET syncedToDrive = 1 WHERE seq IN (:seqs)") suspend fun markSynced(seqs: List<Long>)
    @Query("SELECT COUNT(*) FROM ledger") suspend fun count(): Long
}

@Database(entities = [LedgerRow::class], version = 1, exportSchema = false)
abstract class LedgerDatabase : RoomDatabase() {
    abstract fun ledgerDao(): LedgerDao

    companion object {
        /** Opens the ledger encrypted at rest (SQLCipher), key protected by Android Keystore. */
        fun open(context: Context): LedgerDatabase {
            System.loadLibrary("sqlcipher")
            val passphrase = DbKey.passphrase(context)
            return Room.databaseBuilder(context, LedgerDatabase::class.java, "omniguide-ledger.db")
                .openHelperFactory(SupportOpenHelperFactory(passphrase))
                .build()
        }
    }
}

/** A random 32-byte database key, stored wrapped by an AES-256-GCM key that never leaves the Keystore. */
internal object DbKey {
    private const val ALIAS = "omniguide-ledger-key"
    private const val PREFS = "omniguide-secure"
    private const val PREF_KEY = "wrapped_db_key"

    fun passphrase(context: Context): ByteArray {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        prefs.getString(PREF_KEY, null)?.let { return unwrap(it) }
        val raw = ByteArray(32).also { SecureRandom().nextBytes(it) }
        prefs.edit().putString(PREF_KEY, wrap(raw)).apply()
        return raw
    }

    private fun keystoreKey(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return gen.generateKey()
    }

    private fun wrap(raw: ByteArray): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, keystoreKey()) }
        val out = c.iv + c.doFinal(raw)
        return Base64.encodeToString(out, Base64.NO_WRAP)
    }

    private fun unwrap(stored: String): ByteArray {
        val bytes = Base64.decode(stored, Base64.NO_WRAP)
        val iv = bytes.copyOfRange(0, 12)
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, keystoreKey(), GCMParameterSpec(128, iv))
        return c.doFinal(bytes.copyOfRange(12, bytes.size))
    }
}
