package dev.obddrive.bridge.rec

import java.nio.ByteBuffer
import java.nio.ByteOrder

/**
 * Binary motion blocks (little-endian), decoded by tools/ingest.py. One block = 32-byte header + `count` samples:
 *   header: u32 magic "IMU1", u8 version=1, u8 stream=1, u16 count, i64 ns_first, f32 acc_scale, f32 gyro_scale,
 *           f32 quat_scale, u32 reserved
 *   sample: i32 ns delta from ns_first, i16 ax ay az (m/s² = v*acc_scale), i16 gx gy gz (rad/s = v*gyro_scale),
 *           i16 qx qy qz qw (quaternion = v*quat_scale)                                   → 24 bytes
 */
object ImuEncoder {
    const val MAGIC = 0x31554D49            // "IMU1" read as little-endian u32
    const val VERSION = 1
    const val STREAM_IMU = 1
    const val HEADER_BYTES = 32
    const val SAMPLE_BYTES = 24
    const val ACC_SCALE = 0.00980665f       // 1 mg per LSB, ±32 g fits int16
    const val GYRO_SCALE = 0.000174533f     // 0.01 °/s per LSB, in rad/s
    const val QUAT_SCALE = 1f / 32767f

    class Sample(val ns: Long, val a: FloatArray, val g: FloatArray, val q: FloatArray)

    private fun q16(v: Float, scale: Float): Short {
        val r = Math.round(v / scale)
        return (if (r > Short.MAX_VALUE) Short.MAX_VALUE.toInt() else if (r < Short.MIN_VALUE) Short.MIN_VALUE.toInt() else r).toShort()
    }

    /** Encode up to 65535 samples that share the block's first timestamp (deltas must fit int32: < 2.1 s). */
    fun encode(samples: List<Sample>): ByteArray {
        require(samples.isNotEmpty() && samples.size <= 0xFFFF) { "bad block size ${samples.size}" }
        val nsFirst = samples.first().ns
        val buf = ByteBuffer.allocate(HEADER_BYTES + SAMPLE_BYTES * samples.size).order(ByteOrder.LITTLE_ENDIAN)
        buf.putInt(MAGIC).put(VERSION.toByte()).put(STREAM_IMU.toByte()).putShort(samples.size.toShort()).putLong(nsFirst)
        buf.putFloat(ACC_SCALE).putFloat(GYRO_SCALE).putFloat(QUAT_SCALE).putInt(0)
        for (s in samples) {
            buf.putInt((s.ns - nsFirst).coerceIn(Int.MIN_VALUE.toLong(), Int.MAX_VALUE.toLong()).toInt())
            for (i in 0..2) buf.putShort(q16(s.a.getOrElse(i) { 0f }, ACC_SCALE))
            for (i in 0..2) buf.putShort(q16(s.g.getOrElse(i) { 0f }, GYRO_SCALE))
            for (i in 0..3) buf.putShort(q16(s.q.getOrElse(i) { if (i == 3) 1f else 0f }, QUAT_SCALE))
        }
        return buf.array()
    }
}
