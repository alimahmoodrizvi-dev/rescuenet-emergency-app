package com.rescuenet.app.data.repository

import kotlinx.coroutines.CancellationException

/**
 * Runs [block] and returns its result, or null if anything goes wrong. For the optional extras
 * attached to a message (the person's name and phone number): a problem reading or tidying one
 * of those must never stop a help request or an "I'm safe" from being sent — the message simply
 * goes without it. Cancellation is still passed on, so cancelling work behaves normally.
 */
inline fun <T> bestEffort(block: () -> T): T? =
    try {
        block()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Throwable) {
        null
    }
