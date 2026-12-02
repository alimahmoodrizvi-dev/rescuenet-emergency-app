@file:OptIn(ExperimentalMaterial3Api::class)

package com.rescuenet.app.ui.screens

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.rescuenet.app.data.model.FamilyMember
import com.rescuenet.app.data.model.SafetyStatus
import com.rescuenet.app.data.viewmodel.HomeViewModel
import kotlinx.coroutines.launch
import com.rescuenet.app.ui.components.ImSafeButton
import com.rescuenet.app.ui.components.NeedHelpButton
import com.rescuenet.app.ui.components.NetworkStatusBanner
import com.rescuenet.app.ui.components.SecondaryActionCard

@Composable
fun HomeScreen(
    onNeedHelp: () -> Unit,
    onImSafe: () -> Unit,
    onMyLocation: () -> Unit,
    onNearbyHelp: () -> Unit,
    onSafeRoute: () -> Unit,
    onNetworkStatus: () -> Unit,
    onFamily: () -> Unit,
    onSettings: () -> Unit,
    onDemoMode: () -> Unit,
    viewModel: HomeViewModel = hiltViewModel(),
) {
    val networkStatus by viewModel.networkStatus.collectAsState()
    val myStatus by viewModel.myStatus.collectAsState()
    val snackbarHostState = remember { SnackbarHostState() }
    val scope = rememberCoroutineScope()

    // "I'm safe" tells rescuers they can stop looking for you, so a stray tap must never be enough:
    // it takes two deliberate confirmations. 0 = nothing showing, 1 = first question, 2 = final check.
    var safeConfirmStep by remember { mutableStateOf(0) }

    val sendImSafe: () -> Unit = {
        onImSafe()
        // Without this the tap looked like it did nothing: the status is saved to a
        // row that isn't shown anywhere, so say plainly what just happened.
        scope.launch {
            snackbarHostState.showSnackbar(
                if (networkStatus.internetConnected) {
                    "Marked safe. Sending your status now."
                } else {
                    "Marked safe. Saved on this phone — it will be sent as soon as you're back online."
                }
            )
        }
    }

    if (safeConfirmStep == 1) {
        AlertDialog(
            onDismissRequest = { safeConfirmStep = 0 },
            title = { Text("Are you safe?") },
            text = { Text("Only continue if you are out of danger and no longer need help.") },
            confirmButton = { TextButton(onClick = { safeConfirmStep = 2 }) { Text("Yes, I'm safe") } },
            dismissButton = { TextButton(onClick = { safeConfirmStep = 0 }) { Text("Cancel") } },
        )
    }
    if (safeConfirmStep == 2) {
        AlertDialog(
            onDismissRequest = { safeConfirmStep = 0 },
            title = { Text("Please confirm") },
            text = {
                Text(
                    "Rescuers will be told you are safe and may stop looking for you. " +
                        "Do you want to send this now?"
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    safeConfirmStep = 0
                    sendImSafe()
                }) { Text("Confirm — I'm safe") }
            },
            dismissButton = { TextButton(onClick = { safeConfirmStep = 0 }) { Text("Go back") } },
        )
    }

    Scaffold(
        snackbarHost = { SnackbarHost(snackbarHostState) },
        topBar = {
            TopAppBar(
                title = { Text("RescueNet") },
                actions = {
                    IconButton(onClick = onFamily) { Icon(Icons.Filled.Groups, contentDescription = "Family") }
                    IconButton(onClick = onSettings) { Icon(Icons.Filled.Settings, contentDescription = "Settings") }
                }
            )
        }
    ) { padding ->
        Column(
            Modifier
                .padding(padding)
                .padding(horizontal = 20.dp)
                .verticalScroll(rememberScrollState()),
        ) {
            Spacer(Modifier.height(8.dp))

            NetworkStatusBanner(
                internetConnected = networkStatus.internetConnected,
                nearbyNodes = networkStatus.nearbyNodeCount,
                lastSyncLabel = networkStatus.lastSyncLabel,
                modifier = Modifier.clickable(onClick = onNetworkStatus)
            )

            Spacer(Modifier.height(20.dp))

            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                NeedHelpButton(onClick = onNeedHelp)
            }

            Spacer(Modifier.height(20.dp))

            ImSafeButton(onClick = { safeConfirmStep = 1 })

            MyStatusLine(myStatus)

            Spacer(Modifier.height(20.dp))

            LazyVerticalGrid(
                columns = GridCells.Fixed(2),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                modifier = Modifier.height(220.dp)
            ) {
                items(quickActions(onMyLocation, onNearbyHelp, onSafeRoute, onDemoMode)) { action ->
                    SecondaryActionCard(icon = action.icon, label = action.label, onClick = action.onClick)
                }
            }

            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun MyStatusLine(myStatus: FamilyMember?) {
    val text = if (myStatus == null) {
        "Your status: not shared yet"
    } else {
        when (myStatus.status) {
            SafetyStatus.SAFE -> "Your status: Safe · updated ${myStatus.lastUpdatedLabel}"
            SafetyStatus.NEEDS_HELP -> "Your status: Needs help · updated ${myStatus.lastUpdatedLabel}"
            SafetyStatus.UNKNOWN -> "Your status: not shared yet"
        }
    }
    Text(
        text,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(top = 8.dp, start = 4.dp),
    )
}

private data class QuickAction(
    val icon: androidx.compose.ui.graphics.vector.ImageVector,
    val label: String,
    val onClick: () -> Unit
)

private fun quickActions(
    onMyLocation: () -> Unit,
    onNearbyHelp: () -> Unit,
    onSafeRoute: () -> Unit,
    onDemoMode: () -> Unit,
) = listOf(
    QuickAction(Icons.Filled.MyLocation, "My Location", onMyLocation),
    QuickAction(Icons.Filled.LocalHospital, "Nearby Help", onNearbyHelp),
    QuickAction(Icons.Filled.Map, "Safe Route", onSafeRoute),
    QuickAction(Icons.Filled.PlayCircle, "Demo Mode", onDemoMode),
)
