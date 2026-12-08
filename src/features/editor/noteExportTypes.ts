export const noteExportFormats = ['pdf', 'png', 'docx'] as const
export type NoteExportFormat = typeof noteExportFormats[number]
