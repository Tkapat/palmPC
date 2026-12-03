package app.palmpc.transfer

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.TypeConverters

@Database(
    entities = [BatchEntity::class, TransferEntity::class],
    version = 1,
    exportSchema = true,
)
@TypeConverters(TransferConverters::class)
abstract class TransferDatabase : RoomDatabase() {
    abstract fun batches(): BatchDao

    abstract fun transfers(): TransferDao

    companion object {
        @Volatile
        private var instance: TransferDatabase? = null

        fun getInstance(context: Context): TransferDatabase =
            instance ?: synchronized(this) {
                instance ?: build(context).also { instance = it }
            }

        fun build(context: Context): TransferDatabase =
            Room.databaseBuilder(context.applicationContext, TransferDatabase::class.java, "transfers.db")
                .fallbackToDestructiveMigrationOnDowngrade()
                .build()

        fun close() {
            synchronized(this) {
                instance?.close()
                instance = null
            }
        }
    }
}
