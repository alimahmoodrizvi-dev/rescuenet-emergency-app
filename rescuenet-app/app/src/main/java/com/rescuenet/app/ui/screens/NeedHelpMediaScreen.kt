@file:OptIn(ExperimentalMaterial3Api::class)

package com.rescuenet.app.ui.screens

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.rescuenet.app.data.media.PhotoProcessor
import com.rescuenet.app.data.viewmodel.EmergencyReportViewModel

@Composable
fun NeedHelpMediaScreen(
    viewModel: EmergencyReportViewModel,
    isOffline: Boolean,
    onSend: () -> Unit,
) {
    val draft by viewModel.draft.collectAsState()
    val photo by viewModel.photo.collectAsState()
    val photoBusy by viewModel.photoBusy.collectAsState()
    val photoMessage by viewModel.photoMessage.collectAsState()
    val context = LocalContext.current

    // Where the camera app will save the picture it is about to take.
    var pendingCameraUri by rememberSaveable { mutableStateOf<Uri?>(null) }

    val takePicture = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { saved ->
        val uri = pendingCameraUri
        pendingCameraUri = null
        if (saved && uri != null) viewModel.attachPhotoFromUri(uri)
    }
    val pickFromGallery = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) viewModel.attachPhotoFromUri(uri)
    }
    val launchCamera: () -> Unit = {
        val uri = PhotoProcessor.newCameraUri(context)
        pendingCameraUri = uri
        takePicture.launch(uri)
    }
    // The app declares the CAMERA permission, so Android refuses to open the camera until the user
    // has been asked — launching it without asking would crash.
    val askForCamera = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) {
            launchCamera()
        } else {
            viewModel.setPhotoMessage(
                "Camera permission was denied, so the camera can't open. You can still choose a photo from your gallery."
            )
        }
    }

    Scaffold(
        topBar = { TopAppBar(title = { Text("Anything else? (optional)") }) },
        bottomBar = {
            Button(
                onClick = {
                    viewModel.requestAiSummary(isOffline)
                    onSend()
                },
                // Don't send while a photo is still being prepared, or it would be left behind.
                enabled = !photoBusy,
                modifier = Modifier.fillMaxWidth().padding(16.dp).height(56.dp)
            ) { Text("Send Emergency Report", style = MaterialTheme.typography.titleMedium) }
        }
    ) { padding ->
        Column(Modifier.padding(padding).verticalScroll(rememberScrollState()).padding(20.dp)) {
            Text(
                "You don't need to fill this out. Every field is optional — the details you already gave are enough to send help.",
                style = MaterialTheme.typography.bodyMedium
            )
            Spacer(Modifier.height(16.dp))

            OutlinedTextField(
                value = draft.description,
                onValueChange = viewModel::setDescription,
                label = { Text("Describe what's happening (any language)") },
                modifier = Modifier.fillMaxWidth(),
                minLines = 3
            )

            Spacer(Modifier.height(16.dp))
            Text("Add a photo", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(4.dp))
            Text(
                "Your report is sent first; the photo follows as soon as there is a connection. " +
                    "Only rescue coordinators can see it.",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedButton(
                    onClick = {
                        val allowed = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
                            PackageManager.PERMISSION_GRANTED
                        if (allowed) launchCamera() else askForCamera.launch(Manifest.permission.CAMERA)
                    },
                    enabled = !photoBusy,
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Filled.CameraAlt, contentDescription = null)
                    Spacer(Modifier.width(6.dp))
                    Text("Take photo")
                }
                OutlinedButton(
                    onClick = { pickFromGallery.launch("image/*") },
                    enabled = !photoBusy,
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Filled.PhotoLibrary, contentDescription = null)
                    Spacer(Modifier.width(6.dp))
                    Text("Gallery")
                }
            }

            if (photoBusy) {
                Spacer(Modifier.height(12.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                    Spacer(Modifier.width(10.dp))
                    Text("Preparing photo…", style = MaterialTheme.typography.bodyMedium)
                }
            }

            photoMessage?.let {
                Spacer(Modifier.height(8.dp))
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }

            photo?.let { bytes ->
                val thumbnail = remember(bytes) {
                    val options = BitmapFactory.Options().apply { inSampleSize = 4 }
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)?.asImageBitmap()
                }
                Spacer(Modifier.height(12.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    thumbnail?.let {
                        Image(
                            bitmap = it,
                            contentDescription = "Photo attached to your report",
                            modifier = Modifier.size(120.dp).clip(RoundedCornerShape(8.dp)),
                            contentScale = ContentScale.Crop,
                        )
                        Spacer(Modifier.width(12.dp))
                    }
                    Column {
                        Text("Photo attached (${bytes.size / 1024} KB)", style = MaterialTheme.typography.bodyMedium)
                        TextButton(onClick = viewModel::removePhoto) { Text("Remove photo") }
                    }
                }
            }
        }
    }
}
