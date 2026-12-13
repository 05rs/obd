package dev.obddrive.bridge

import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/** Quick Settings tile: one tap opens a 15-minute sync window (or closes the current one). */
class SyncTile : TileService() {
    override fun onStartListening() { render(SyncService.running) }

    override fun onClick() {
        val active = if (SyncService.running) { SyncService.stop(this); false } else SyncService.start(this)
        render(active)
    }

    private fun render(active: Boolean) {
        qsTile?.apply {
            label = "Sync trips"
            state = if (active) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
            updateTile()
        }
    }
}
