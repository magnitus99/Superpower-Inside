import type { App, TFile } from 'obsidian';
import type { ChatConfig, SearchConfig } from '../settings';
import {
  getEffectiveExcludePaths,
  getSearchCandidateFiles,
  isExcludedPath,
  isExplicitSearchReadAllowed,
  isSearchCandidateFile,
} from '../utils/vault';
import type { NativeVaultFileScope } from './obsidian-native-vault-port';

export class SearchNativeVaultFileScope implements NativeVaultFileScope {
  constructor(
    private readonly app: App,
    private readonly getSearchConfig: () => SearchConfig,
    private readonly getChatConfig: () => ChatConfig,
  ) {}

  listCandidateFiles(): Promise<readonly TFile[]> {
    return getSearchCandidateFiles(this.app.vault, this.getSearchConfig(), this.getChatConfig());
  }

  isCandidateFile(file: TFile): Promise<boolean> {
    return isSearchCandidateFile(this.app.vault, file, this.getSearchConfig(), this.getChatConfig());
  }

  isExplicitReadAllowed(file: TFile): Promise<boolean> {
    return isExplicitSearchReadAllowed(
      this.app.vault,
      file,
      this.getSearchConfig(),
      this.getChatConfig(),
    );
  }

  isPathVisible(path: string): boolean {
    return !isExcludedPath(
      path,
      getEffectiveExcludePaths(this.getSearchConfig(), this.getChatConfig(), this.app.vault.configDir),
    );
  }
}
