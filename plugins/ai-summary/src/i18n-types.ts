declare module "@openrin/i18n" {
  interface I18nKeyRegistry {
    readonly "adminEditor.aiSummary": true;
    readonly "adminEditor.summarizing": true;
  }

  interface ServerErrorKeyRegistry {
    readonly "ai.translationNotFound": true;
    readonly "ai.entryContentEmpty": true;
  }
}

export {};
