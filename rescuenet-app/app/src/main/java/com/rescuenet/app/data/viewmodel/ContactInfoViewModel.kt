package com.rescuenet.app.data.viewmodel

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.rescuenet.app.data.model.PersonNames
import com.rescuenet.app.data.model.PhoneNumbers
import com.rescuenet.app.data.repository.bestEffort
import com.rescuenet.app.data.settings.SettingsDataStore
import dagger.hilt.android.lifecycle.HiltViewModel
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import javax.inject.Inject

/** The user's own phone number — optional, and only ever shared with rescuers. */
@HiltViewModel
class ContactInfoViewModel @Inject constructor(
    private val settings: SettingsDataStore,
) : ViewModel() {

    /** null until the saved value has been read, so the field isn't seeded with a false blank. */
    val myPhone: StateFlow<String?> = settings.myPhone
        .stateIn(viewModelScope, SharingStarted.Eagerly, null)

    /** The name shown to rescuers; null until the saved value has been read. */
    val myName: StateFlow<String?> = settings.myName
        .stateIn(viewModelScope, SharingStarted.Eagerly, null)

    /** Saved tidied up; blank clears it. */
    fun saveName(raw: String) {
        // Typing in a field must never be able to crash the app, whatever goes wrong while saving.
        viewModelScope.launch { bestEffort { settings.setMyName(PersonNames.clean(raw) ?: "") } }
    }

    /** Blank clears the saved number; a valid number is saved cleaned-up; anything else is ignored
     *  (the field shows an error and keeps what was saved before). */
    fun savePhone(raw: String) {
        viewModelScope.launch {
            bestEffort {
                if (raw.isBlank()) {
                    settings.setMyPhone("")
                } else {
                    PhoneNumbers.normalize(raw)?.let { settings.setMyPhone(it) }
                }
            }
        }
    }
}
