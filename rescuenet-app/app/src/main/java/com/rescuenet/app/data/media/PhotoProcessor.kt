package com.rescuenet.app.data.media

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.max

/**
 * Turns whatever the camera or gallery gives us into a small, upright JPEG that is practical to
 * send from a phone in a disaster (a few hundred KB, not 8 MB), and keeps the camera's temporary
 * files out of the way.
 */
object PhotoProcessor {
    const val MAX_EDGE_PX = 1280
    const val TARGET_BYTES = 300_000
    private val QUALITIES = intArrayOf(80, 70, 60, 50, 40)

    /** A fresh file address for the camera app to write into (via FileProvider — see AndroidManifest). */
    fun newCameraUri(context: Context): Uri {
        val dir = File(context.cacheDir, "photos").apply { mkdirs() }
        val file = File(dir, "report-${System.currentTimeMillis()}.jpg")
        return FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
    }

    fun clearTemporaryFiles(context: Context) {
        File(context.cacheDir, "photos").listFiles()?.forEach { it.delete() }
    }

    /** null if the image can't be read or can't be made small enough. */
    fun shrinkToJpeg(context: Context, uri: Uri): ByteArray? {
        return try {
            val resolver = context.contentResolver

            // 1. Read only the dimensions first, so a huge photo is never decoded at full size.
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            val boundsStream = resolver.openInputStream(uri) ?: return null
            boundsStream.use { BitmapFactory.decodeStream(it, null, bounds) }
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null

            // 2. Decode at a reduced size.
            var sample = 1
            while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_EDGE_PX) sample *= 2
            val options = BitmapFactory.Options().apply { inSampleSize = sample }
            val decodeStream = resolver.openInputStream(uri) ?: return null
            val decoded = decodeStream.use { BitmapFactory.decodeStream(it, null, options) } ?: return null

            // 3. Stand it upright (phones record rotation in the file instead of turning the pixels).
            val upright = rotate(decoded, rotationDegrees(context, uri))

            // 4. Fit within the maximum size, then squeeze until it is small enough to send.
            compress(fitWithin(upright, MAX_EDGE_PX))
        } catch (e: Exception) {
            null
        } catch (e: OutOfMemoryError) {
            null
        }
    }

    private fun rotationDegrees(context: Context, uri: Uri): Float {
        return try {
            val orientation = context.contentResolver.openInputStream(uri)?.use {
                ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)
            } ?: ExifInterface.ORIENTATION_NORMAL
            when (orientation) {
                ExifInterface.ORIENTATION_ROTATE_90 -> 90f
                ExifInterface.ORIENTATION_ROTATE_180 -> 180f
                ExifInterface.ORIENTATION_ROTATE_270 -> 270f
                else -> 0f
            }
        } catch (e: Exception) {
            0f
        }
    }

    private fun rotate(source: Bitmap, degrees: Float): Bitmap {
        if (degrees == 0f) return source
        val matrix = Matrix().apply { postRotate(degrees) }
        return Bitmap.createBitmap(source, 0, 0, source.width, source.height, matrix, true)
    }

    private fun fitWithin(source: Bitmap, maxEdge: Int): Bitmap {
        val longest = max(source.width, source.height)
        if (longest <= maxEdge) return source
        val scale = maxEdge.toFloat() / longest
        return Bitmap.createScaledBitmap(
            source,
            (source.width * scale).toInt().coerceAtLeast(1),
            (source.height * scale).toInt().coerceAtLeast(1),
            true,
        )
    }

    private fun compress(source: Bitmap): ByteArray? {
        var bitmap = source
        repeat(3) {
            for (quality in QUALITIES) {
                val out = ByteArrayOutputStream()
                bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)
                if (out.size() <= TARGET_BYTES) return out.toByteArray()
            }
            // Still too big at the lowest quality: shrink the picture itself and try again.
            bitmap = Bitmap.createScaledBitmap(
                bitmap,
                (bitmap.width * 0.75f).toInt().coerceAtLeast(1),
                (bitmap.height * 0.75f).toInt().coerceAtLeast(1),
                true,
            )
        }
        return null
    }
}
