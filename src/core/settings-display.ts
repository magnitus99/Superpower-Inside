import { t } from '../i18n';
import { isLocalOllamaBaseUrl } from '../llm/provider-api-format';

export interface ProviderValidationSnapshot {
  providerFingerprint?: string;
  modelsFetched?: boolean;
  connectionTested?: boolean;
  generationTested?: boolean;
  authenticated?: boolean;
  serverReachable?: boolean;
  lastCheckedAt?: number;
  lastError?: string;
}

export function getChatFolderExcludeDescription(saveFolder: string): string {
  const folder = saveFolder.trim() || t('unsetLabel');
  return t('chatFolderExcludeCurrentDesc', { folder });
}

export function shouldShowProviderApiKey(_key: string): boolean {
  return true;
}

export function shouldRequireProviderApiKey(key: string, baseUrl?: string): boolean {
  if (!shouldShowProviderApiKey(key) || key === 'customOpenAI' || key === 'openAICompatible') {
    return false;
  }
  if (key === 'ollama' || key === 'ollamaCloud') {
    return !isLocalOllamaBaseUrl(baseUrl);
  }
  return true;
}
