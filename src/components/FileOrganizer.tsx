import { useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  Edit3,
  ExternalLink,
  FileText,
  Folder,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { FileFolder, PcStorageInfo, VirtualFile } from '../types/tosh';
import { inferFileCategory, isReadableTextFile } from '../utils/assistantHelpers';

export interface LocalFileHandleEntry {
  id: string;
  fileHandle: FileSystemFileHandle;
  dirHandle: FileSystemDirectoryHandle;
}

interface FileOrganizerProps {
  files: VirtualFile[];
  filesAuthorized: boolean;
  onRequestFilesAuth: () => void;
  onCreateFile: (name: string, folder: FileFolder, previewText: string) => void;
  onMoveFile: (fileId: string, folder: FileFolder) => void;
  onDeleteFile: (fileId: string) => void;
  onUpdateFile?: (file: VirtualFile, newContent: string) => Promise<void> | void;
  onImportLocalFiles: (
    imported: VirtualFile[],
    handles?: LocalFileHandleEntry[],
    rootDirHandle?: FileSystemDirectoryHandle
  ) => void;
  onSyncPcFiles?: () => void;
  onCheckPcStorage?: () => void;
  storageInfo?: PcStorageInfo;
  onOpenPcFile?: (file: VirtualFile) => void;
  onAskToshAboutFile?: (file: VirtualFile) => void;
  onExtractTasksFromFile?: (file: VirtualFile) => Promise<void>;
  pcBridgeConnected?: boolean;
  onAutoOrganize: (folder: FileFolder | 'All') => void;
  isProcessing: boolean;
}

const FOLDERS: Array<FileFolder | 'All'> = ['All', 'Downloads', 'Desktop', 'Documents', 'Media', 'Projects'];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function mapDirNameToFolder(dirName: string): FileFolder {
  const lower = dirName.toLowerCase();
  if (lower.includes('download')) return 'Downloads';
  if (lower.includes('document')) return 'Documents';
  if (lower.includes('picture') || lower.includes('photo') || lower.includes('music') || lower.includes('video')) {
    return 'Media';
  }
  if (lower.includes('project') || lower.includes('src') || lower.includes('code') || lower.includes('repo')) {
    return 'Projects';
  }
  return 'Desktop';
}

export function FileOrganizer({
  files,
  filesAuthorized,
  onRequestFilesAuth,
  onCreateFile,
  onMoveFile,
  onDeleteFile,
  onUpdateFile,
  onImportLocalFiles,
  onSyncPcFiles,
  onCheckPcStorage,
  storageInfo,
  onOpenPcFile,
  onAskToshAboutFile,
  onExtractTasksFromFile,
  pcBridgeConnected,
  onAutoOrganize,
  isProcessing,
}: FileOrganizerProps) {
  const [selectedFolder, setSelectedFolder] = useState<FileFolder | 'All'>('Downloads');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFileId, setSelectedFileId] = useState<string | null>(files[0]?.id || null);
  const [extractingId, setExtractingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingFileId, setEditingFileId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [newFileContent, setNewFileContent] = useState('');
  const [localBridgeMsg, setLocalBridgeMsg] = useState<string | null>(null);

  const filteredFiles = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return files.filter((f) => {
      const folderMatch = selectedFolder === 'All' || f.folder === selectedFolder;
      const queryMatch =
        !q ||
        f.name.toLowerCase().includes(q) ||
        f.category.toLowerCase().includes(q) ||
        (f.subPath && f.subPath.toLowerCase().includes(q));
      return folderMatch && queryMatch;
    });
  }, [files, selectedFolder, searchQuery]);

  const activeFile = files.find((f) => f.id === selectedFileId) || filteredFiles[0] || null;

  const handleConnectLocalFolder = async () => {
    setLocalBridgeMsg(null);
    if (!filesAuthorized) {
      onRequestFilesAuth();
    }

    const win = window as unknown as {
      showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
    };

    if (!win.showDirectoryPicker) {
      setLocalBridgeMsg(
        'Direct folder picker requires a Chromium desktop window, or pair the PC Companion Agent in Settings to access permitted PC folders.'
      );
      return;
    }

    try {
      let dirHandle: FileSystemDirectoryHandle;
      try {
        dirHandle = await win.showDirectoryPicker({ mode: 'readwrite' });
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        dirHandle = await win.showDirectoryPicker();
      }

      const targetFolder = mapDirNameToFolder(dirHandle.name);
      const imported: VirtualFile[] = [];
      const handles: LocalFileHandleEntry[] = [];
      const skipNames = new Set(['node_modules', '.git', '$RECYCLE.BIN']);

      const walkDir = async (
        dir: FileSystemDirectoryHandle,
        depth: number,
        subPrefix: string
      ) => {
        if (imported.length >= 60) return;
        const iter = (dir as unknown as {
          values: () => AsyncIterable<FileSystemHandle>;
        }).values();

        for await (const entry of iter) {
          if (imported.length >= 60) break;
          if (entry.name.startsWith('.') || skipNames.has(entry.name)) continue;

          if (entry.kind === 'directory') {
            if (depth < 1) {
              await walkDir(
                entry as FileSystemDirectoryHandle,
                depth + 1,
                subPrefix ? `${subPrefix}/${entry.name}` : entry.name
              );
            }
            continue;
          }

          if (entry.kind === 'file') {
            try {
              const fh = entry as FileSystemFileHandle;
              const fileObj = await fh.getFile();
              const cat = inferFileCategory(fileObj.name);
              const fileId = `local-${Date.now()}-${imported.length}`;

              let previewText = `Local disk file in "${subPrefix || dirHandle.name}"`;
              let content: string | undefined;
              let imageUrl: string | undefined;

              if (isReadableTextFile(fileObj.name) && fileObj.size <= 65536) {
                const rawText = await fileObj.text();
                content = rawText.slice(0, 16000);
                previewText = rawText.slice(0, 1200) || '(Empty file)';
              } else if (cat === 'image' && fileObj.size <= 5 * 1024 * 1024) {
                imageUrl = URL.createObjectURL(fileObj);
              }

              imported.push({
                id: fileId,
                name: fileObj.name,
                folder: targetFolder,
                subPath: subPrefix || dirHandle.name,
                category: cat,
                sizeBytes: fileObj.size,
                modifiedAt: new Date(fileObj.lastModified).toISOString().slice(0, 16).replace('T', ' '),
                previewText,
                content,
                imageUrl,
                source: 'local',
              });
              handles.push({ id: fileId, fileHandle: fh, dirHandle: dir });
            } catch {
              // Skip unreadable file entry
            }
          }
        }
      };

      await walkDir(dirHandle, 0, '');

      if (imported.length > 0) {
        onImportLocalFiles(imported, handles, dirHandle);
        setSelectedFolder(targetFolder);
        setSelectedFileId(imported[0].id);
        setLocalBridgeMsg(
          `Mounted ${imported.length} file(s) from "${dirHandle.name}" into ${targetFolder}. TOSH can now read and write inside this folder.`
        );
      } else {
        onImportLocalFiles([], [], dirHandle);
        setSelectedFolder(targetFolder);
        setLocalBridgeMsg(`Connected empty folder "${dirHandle.name}" (${targetFolder}). You can create new files inside it.`);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      setLocalBridgeMsg(
        err instanceof Error
          ? err.message
          : 'Could not open local folder in this browser context.'
      );
    }
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFileName.trim()) return;
    const targetFolder: FileFolder = selectedFolder === 'All' ? 'Documents' : selectedFolder;
    onCreateFile(newFileName.trim(), targetFolder, newFileContent.trim());
    setNewFileName('');
    setNewFileContent('');
    setShowNewForm(false);
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-[#F3F5F8]">
            File Organizer
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Access, inspect, edit, and organize your permitted local or PC folders with TOSH.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleConnectLocalFolder()}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:bg-[#12151C] dark:text-slate-200 dark:hover:bg-white/[0.05] transition-colors cursor-pointer whitespace-nowrap"
          >
            <HardDrive className="h-3.5 w-3.5" />
            <span>Connect Local Folder</span>
          </button>

          {pcBridgeConnected && onSyncPcFiles && (
            <button
              type="button"
              onClick={onSyncPcFiles}
              className="inline-flex min-h-[40px] items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300 transition-colors cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Sync Permitted PC Files</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => onAutoOrganize(selectedFolder)}
            disabled={isProcessing}
            className="inline-flex min-h-[40px] items-center gap-2 rounded-lg bg-amber-600 px-4 py-2 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400 transition-colors cursor-pointer whitespace-nowrap"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Auto-Organize {selectedFolder === 'All' ? 'All' : selectedFolder}</span>
          </button>
        </div>
      </div>

      {!filesAuthorized && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex items-center gap-2">
            <Lock className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>File Explorer permission is currently restricted for TOSH AI commands.</span>
          </div>
          <button
            type="button"
            onClick={onRequestFilesAuth}
            className="rounded-md bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 cursor-pointer"
          >
            Grant File Permission
          </button>
        </div>
      )}

      {(pcBridgeConnected || storageInfo) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-xs dark:border-white/10 dark:bg-[#12151C]">
          <div className="flex flex-wrap items-center gap-4">
            <div>
              <span className="text-slate-500 dark:text-slate-400">PC Disk Free: </span>
              <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                {storageInfo
                  ? `${formatBytes(storageInfo.freeBytes)} / ${formatBytes(storageInfo.totalBytes)}`
                  : 'Connected — click Check Storage'}
              </span>
            </div>
            {storageInfo && (
              <div>
                <span className="text-slate-500 dark:text-slate-400">Permitted Folders: </span>
                <span className="font-mono font-medium text-slate-800 dark:text-slate-200 tabular-nums">
                  {formatBytes(storageInfo.usedByAllowedBytes)} ({storageInfo.fileCount} files)
                </span>
              </div>
            )}
          </div>
          {pcBridgeConnected && onCheckPcStorage && (
            <button
              type="button"
              onClick={onCheckPcStorage}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Check Storage</span>
            </button>
          )}
        </div>
      )}

      {localBridgeMsg && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300">
          {localBridgeMsg}
        </div>
      )}

      {/* Main Split Explorer */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Folder Sidebar */}
        <div className="lg:col-span-3 rounded-xl border border-slate-200 bg-white p-3 space-y-1 dark:border-white/10 dark:bg-[#12151C]">
          {FOLDERS.map((folder) => {
            const count =
              folder === 'All' ? files.length : files.filter((f) => f.folder === folder).length;
            const active = selectedFolder === folder;
            return (
              <button
                key={folder}
                type="button"
                onClick={() => setSelectedFolder(folder)}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                    : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/[0.04]'
                }`}
              >
                <span className="inline-flex items-center gap-2 truncate">
                  {active ? <FolderOpen className="h-4 w-4 shrink-0" /> : <Folder className="h-4 w-4 shrink-0" />}
                  <span className="truncate">{folder}</span>
                </span>
                <span className="font-mono tabular-nums text-[11px] opacity-75">{count}</span>
              </button>
            );
          })}
        </div>

        {/* File Table + Toolbar */}
        <div className="lg:col-span-9 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#12151C]">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-3 dark:border-white/10">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Filter files by name, source, or subfolder..."
                  className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-amber-500 focus:outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-white"
                />
              </div>

              <button
                type="button"
                onClick={() => setShowNewForm((prev) => !prev)}
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.05] cursor-pointer whitespace-nowrap"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>New File</span>
              </button>
            </div>

            {showNewForm && (
              <form
                onSubmit={handleCreateSubmit}
                className="border-b border-slate-200 bg-slate-50/70 p-3 space-y-2.5 dark:border-white/10 dark:bg-white/[0.02]"
              >
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={newFileName}
                    onChange={(e) => setNewFileName(e.target.value)}
                    placeholder="Filename (e.g., Sprint_Notes.md)"
                    className="h-9 flex-1 min-w-[180px] rounded-md border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-white/10 dark:bg-[#0B0D11] dark:text-white"
                  />
                  <button
                    type="submit"
                    className="h-9 rounded-md bg-amber-600 px-3.5 text-xs font-medium text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 cursor-pointer"
                  >
                    Create in {selectedFolder === 'All' ? 'Documents' : selectedFolder}
                  </button>
                </div>
                <textarea
                  rows={2}
                  value={newFileContent}
                  onChange={(e) => setNewFileContent(e.target.value)}
                  placeholder="Optional text content..."
                  className="w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-white/10 dark:bg-[#0B0D11] dark:text-white"
                />
              </form>
            )}

            {filteredFiles.length === 0 ? (
              <div className="px-4 py-10 text-center space-y-2">
                <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                  No files match this view
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Connect a local folder, sync your paired PC folders, create a file, or clear your search filter.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[340px] overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-white/10 dark:text-slate-400">
                      <th className="px-4 py-2.5 font-medium">Name</th>
                      <th className="px-4 py-2.5 font-medium">Location</th>
                      <th className="px-4 py-2.5 font-medium text-right">Size</th>
                      <th className="px-4 py-2.5 font-medium text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-white/10">
                    {filteredFiles.map((file) => {
                      const isSelected = activeFile?.id === file.id;
                      return (
                        <tr
                          key={file.id}
                          onClick={() => setSelectedFileId(file.id)}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-amber-500/10'
                              : 'hover:bg-slate-50 dark:hover:bg-white/[0.02]'
                          }`}
                        >
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-2 min-w-0">
                              {file.category === 'image' ? (
                                <ImageIcon className="h-4 w-4 text-amber-500 shrink-0" />
                              ) : (
                                <FileText className="h-4 w-4 text-slate-400 shrink-0" />
                              )}
                              <span className="font-medium text-slate-900 dark:text-slate-100 truncate">
                                {file.name}
                              </span>
                              {(file.source === 'local' || file.source === 'pc') && (
                                <span className="rounded px-1.5 py-0.5 text-[10px] font-mono uppercase bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 shrink-0">
                                  {file.source === 'pc' ? 'PC' : 'Disk'}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-slate-600 dark:text-slate-400 whitespace-nowrap">
                            {file.folder}
                            {file.subPath ? ` / ${file.subPath}` : ''}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                            {formatBytes(file.sizeBytes)}
                          </td>
                          <td
                            className="px-4 py-2.5 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="inline-flex items-center gap-1.5">
                              <select
                                aria-label={`Move ${file.name} to folder`}
                                value={file.folder}
                                onChange={(e) => onMoveFile(file.id, e.target.value as FileFolder)}
                                className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-700 dark:border-white/10 dark:bg-[#0B0D11] dark:text-slate-300 cursor-pointer"
                              >
                                {FOLDERS.filter((f) => f !== 'All').map((dest) => (
                                  <option key={dest} value={dest}>
                                    {dest}
                                  </option>
                                ))}
                              </select>
                              {confirmDeleteId === file.id ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeleteId(null);
                                      onDeleteFile(file.id);
                                    }}
                                    className="rounded bg-red-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-red-700 cursor-pointer"
                                  >
                                    Delete
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="rounded border border-slate-200 px-1.5 py-1 text-[11px] text-slate-600 hover:bg-slate-100 dark:border-white/10 dark:text-slate-300 cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (file.source === 'pc' || file.source === 'local') {
                                      setConfirmDeleteId(file.id);
                                    } else {
                                      onDeleteFile(file.id);
                                    }
                                  }}
                                  aria-label={`Delete ${file.name}`}
                                  title={
                                    file.source === 'pc' || file.source === 'local'
                                      ? `Delete ${file.name} from device storage`
                                      : `Delete ${file.name}`
                                  }
                                  className="rounded p-1.5 text-slate-400 hover:bg-red-500/10 hover:text-red-500 cursor-pointer"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Selected File Inspector */}
          {activeFile && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 dark:border-white/10 dark:bg-[#12151C]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    {activeFile.name}
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {activeFile.folder}
                    {activeFile.subPath ? ` / ${activeFile.subPath}` : ''} · {activeFile.category} ·{' '}
                    <span className="font-mono tabular-nums">{formatBytes(activeFile.sizeBytes)}</span> · Modified{' '}
                    <span className="font-mono tabular-nums">{activeFile.modifiedAt}</span>
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {activeFile.source === 'pc' && pcBridgeConnected && onOpenPcFile && (
                    <button
                      type="button"
                      onClick={() => onOpenPcFile(activeFile)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] cursor-pointer"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>Open on PC</span>
                    </button>
                  )}
                  {onUpdateFile &&
                    activeFile.category !== 'image' &&
                    (isReadableTextFile(activeFile.name) || typeof activeFile.content === 'string') && (
                      <button
                        type="button"
                        onClick={() => {
                          if (editingFileId === activeFile.id) {
                            setEditingFileId(null);
                          } else {
                            setEditingFileId(activeFile.id);
                            setEditDraft(activeFile.content ?? activeFile.previewText ?? '');
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] cursor-pointer"
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                        <span>{editingFileId === activeFile.id ? 'Cancel Edit' : 'Edit Content'}</span>
                      </button>
                    )}
                  {onExtractTasksFromFile && (activeFile.content || activeFile.previewText) && (
                    <button
                      type="button"
                      disabled={extractingId === activeFile.id}
                      onClick={async () => {
                        setExtractingId(activeFile.id);
                        try {
                          await onExtractTasksFromFile(activeFile);
                        } finally {
                          setExtractingId(null);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/[0.05] cursor-pointer"
                    >
                      <CheckSquare className="h-3.5 w-3.5" />
                      <span>{extractingId === activeFile.id ? 'Extracting...' : 'Extract Tasks'}</span>
                    </button>
                  )}
                  {onAskToshAboutFile && (
                    <button
                      type="button"
                      onClick={() => onAskToshAboutFile(activeFile)}
                      disabled={isProcessing}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600/15 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-600/25 dark:text-amber-300 cursor-pointer disabled:opacity-50"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>Inspect with TOSH</span>
                    </button>
                  )}
                </div>
              </div>

              {activeFile.imageUrl ? (
                <div className="overflow-hidden rounded-lg border border-slate-200 bg-slate-950 dark:border-white/10">
                  <img
                    src={activeFile.imageUrl}
                    alt={activeFile.name}
                    referrerPolicy="no-referrer"
                    className="max-h-64 w-full object-cover"
                  />
                </div>
              ) : editingFileId === activeFile.id && onUpdateFile ? (
                <div className="space-y-2.5">
                  <textarea
                    rows={8}
                    value={editDraft}
                    onChange={(e) => setEditDraft(e.target.value)}
                    className="w-full rounded-lg border border-amber-500/50 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-900 focus:outline-none dark:bg-[#0B0D11] dark:text-slate-100"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingFileId(null)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" />
                      <span>Cancel</span>
                    </button>
                    <button
                      type="button"
                      disabled={savingEdit}
                      onClick={async () => {
                        setSavingEdit(true);
                        try {
                          await onUpdateFile(activeFile, editDraft);
                          setEditingFileId(null);
                          setLocalBridgeMsg(`Saved changes to ${activeFile.name}.`);
                        } finally {
                          setSavingEdit(false);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-amber-700 disabled:opacity-50 dark:bg-amber-500 dark:text-slate-950 cursor-pointer"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>{savingEdit ? 'Saving...' : 'Save File'}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-slate-700 dark:border-white/10 dark:bg-[#0B0D11] dark:text-slate-300">
                  {activeFile.content || activeFile.previewText || 'Binary asset — no text preview available.'}
                </pre>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
