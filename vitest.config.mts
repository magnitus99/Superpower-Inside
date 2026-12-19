import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['main.test.ts', 'src/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/.test-vault/**', '**/.agents/**', '**/marketing/**', '**/.local/**', 'scripts/**'],
    setupFiles: ['./src/test/setup.ts'],
    // 실제 소켓·자식 프로세스 테스트가 CPU 포화로 연결 예산을 잃지 않게 합니다.
    maxWorkers: 4,
    // 전체 스위트를 병렬 실행하면 무거운 통합·서브프로세스 테스트가 기본 5초를 넘깁니다.
    // 단정은 그대로 두고 실제 실행 예산만 넉넉히 잡습니다.
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
