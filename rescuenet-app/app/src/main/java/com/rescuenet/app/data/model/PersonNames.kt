package com.rescuenet.app.data.model

/**
 * Tidies a name the user typed before it is saved or sent. Mirrors the backend's
 * `normalize_name`: line breaks and tabs become spaces, invisible and control characters are
 * dropped, runs of spaces collapse, and the result is capped at 60 characters. Works for any
 * language — it never judges what a name looks like. Blank becomes null.
 */
object PersonNames {
    const val MAX_LENGTH = 60

    private val whitespace = Regex("(?U)\\s+")
    private val invisible = Regex("[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2066-\\u2069]")

    fun clean(raw: String?): String? {
        if (raw == null) return null
        val spaced = raw.replace(whitespace, " ")
        val cleaned = spaced.replace(invisible, "").trim()
        return cleaned.take(MAX_LENGTH).trim().ifEmpty { null }
    }
}
