package com.rescuenet.app.data.model

/**
 * Tidies a name the user typed before it is saved or sent. Matches the backend's
 * `normalize_name`: whitespace of every kind (spaces, tabs, line breaks, non-breaking and
 * ideographic spaces) becomes a single space, invisible and control characters are dropped,
 * and the result is capped at 60 characters. Works for any language — it never judges what a
 * name looks like. Blank becomes null.
 *
 * Deliberately written without regular expressions: Android's regex engine differs from
 * desktop Java's (it rejects flags such as `(?U)`), and a regex that fails to compile here
 * would crash the app the first time a name is typed or a report is sent.
 */
object PersonNames {
    const val MAX_LENGTH = 60

    fun clean(raw: String?): String? {
        if (raw == null) return null
        val result = StringBuilder(raw.length)
        var lastWasSpace = false
        for (ch in raw) {
            if (ch.isWhitespace() || Character.isSpaceChar(ch)) {
                if (!lastWasSpace) result.append(' ')
                lastWasSpace = true
            } else if (!isInvisible(ch)) {
                result.append(ch)
                lastWasSpace = false
            }
        }
        return result.toString().trim().take(MAX_LENGTH).trim().ifEmpty { null }
    }

    /** Control characters, zero-width and direction-changing characters that can hide or reorder text. */
    private fun isInvisible(ch: Char): Boolean {
        val c = ch.code
        return c <= 0x1F || c in 0x7F..0x9F || c in 0x200B..0x200F || c in 0x2028..0x202E || c in 0x2066..0x2069
    }
}
