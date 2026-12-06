# Vault backup: zips your notes folder into the backups folder as <prefix>-YYYY-MM-DD_HHmm.zip and keeps the newest 30.
# Centauri's ARCHIVE button runs this with the folders from config.json. Prints one line; the word FAILED tells Centauri something went wrong.
param(
    [Parameter(Mandatory = $true)][string]$Vault,
    [Parameter(Mandatory = $true)][string]$Dest,
    [string]$Prefix = 'vault',
    [int]$Keep     = 30
)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
    New-Item -ItemType Directory -Force $Dest | Out-Null
    $name = $Prefix + '-' + (Get-Date -Format 'yyyy-MM-dd_HHmm') + '.zip'
    $zip  = Join-Path $Dest $name
    $tmp  = "$zip.partial"
    if (Test-Path $tmp) { Remove-Item $tmp -Force }
    $root = (Resolve-Path $Vault).Path.TrimEnd('\') + '\'
    $archive = [System.IO.Compression.ZipFile]::Open($tmp, 'Create')
    $count = 0; $skipped = 0
    try {
        Get-ChildItem -LiteralPath $Vault -Recurse -File -Force | Where-Object { $_.FullName -notmatch '\\\.stversions\\|\\\.stfolder\\|\\\.trash\\' } | ForEach-Object {
            try {
                [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $_.FullName, $_.FullName.Substring($root.Length), 'Optimal') | Out-Null
                $count++
            } catch { $skipped++ }    # a file another program is busy with; the next backup gets it
        }
    } finally { $archive.Dispose() }
    Move-Item $tmp $zip -Force
    Get-ChildItem $Dest -Filter "$Prefix-*.zip" | Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep | Remove-Item -Force
    $mb = [math]::Round((Get-Item $zip).Length / 1MB, 1)
    $note = if ($skipped) { " ($skipped busy file(s) skipped)" } else { '' }
    Write-Output "Backed up $count files ($mb MB) to $zip$note"
} catch {
    Write-Output "Backup FAILED: $($_.Exception.Message)"
    exit 1
}
