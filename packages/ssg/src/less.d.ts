declare module "less" {
  export interface LessFileManager {
    supports(
      filename: string,
      currentDirectory: string,
      options: Record<string, unknown>,
      environment: unknown,
    ): boolean;
    supportsSync(
      filename: string,
      currentDirectory: string,
      options: Record<string, unknown>,
      environment: unknown,
    ): boolean;
    loadFile(
      filename: string,
      currentDirectory: string,
      options: Record<string, unknown>,
      environment: unknown,
    ): Promise<{ contents: string; filename: string }>;
  }

  export interface LessPlugin {
    install(lessInstance: LessStatic, pluginManager: { addFileManager(fm: unknown): void }): void;
  }

  export interface LessRenderOptions {
    filename?: string;
    paths?: string[];
    compress?: boolean;
    plugins?: LessPlugin[];
  }

  export interface LessRenderOutput {
    css: string;
    imports: string[];
  }

  export interface LessStatic {
    FileManager: new () => LessFileManager;
    render(input: string, options?: LessRenderOptions): Promise<LessRenderOutput>;
  }

  const less: LessStatic;
  export default less;
}
