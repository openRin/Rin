declare module "@openrin/i18n" {
  interface I18nKeyRegistry {
    readonly "adminEditor.aiSummary": true;
    readonly "adminEditor.summarizing": true;
    readonly "entry.aiSummaryTitle": true;
  }

  interface ServerErrorKeyRegistry {
    readonly "ai.translationNotFound": true;
    readonly "ai.entryContentEmpty": true;
    readonly "entries.invalidId": true;
  }
}

export {};
