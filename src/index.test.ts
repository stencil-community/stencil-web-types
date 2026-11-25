import type { MockInstance } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type WebTypesConfig, webTypesOutputTarget } from './index.js';
import type { BuildCtx, CompilerCtx, Config } from '@stencil/core/compiler';
import { join, normalize } from 'path';

vi.mock('./generate-web-types.js', () => ({ generateWebTypes: () => ({}) }));

/**
 * Run the output target's generator, returning the path that it wrote to
 */
const getWrittenPath = async (outputTarget: ReturnType<typeof webTypesOutputTarget>): Promise<string> => {
  const writeFile = vi.fn<(path: string, content: string) => void>();
  const compilerCtx = { fs: { writeFile } } as unknown as CompilerCtx;
  const buildCtx = { createTimeSpan: () => ({ finish: () => null }) } as unknown as BuildCtx;

  await outputTarget.generator({ rootDir: '' }, compilerCtx, buildCtx, {} as any);

  return writeFile.mock.calls[0]![0];
};

describe('webTypesOutputTarget', () => {
  describe('validate', () => {
    describe('WebTypesConfig field validation', () => {
      describe('outFile', () => {
        let consoleWarnSpy: MockInstance<typeof console.warn>;

        beforeEach(() => {
          consoleWarnSpy = vi.spyOn(console, 'warn');
          consoleWarnSpy.mockImplementation(() => null);
        });

        afterEach(() => {
          vi.restoreAllMocks();
        });

        it.each([normalize('/user/defined/directory/web-types.json'), normalize('/user/defined/directory/types.json')])(
          "does not override a user-provided, absolute path, '%s'",
          async (expectedDir) => {
            const outputTarget = webTypesOutputTarget({ outFile: expectedDir });

            outputTarget.validate!({ rootDir: '' }, []);

            expect(await getWrittenPath(outputTarget)).toBe(expectedDir);
          },
        );

        it.each([normalize('/user/defined/directory/web-types.json'), normalize('/user/defined/directory/types.json')])(
          "logs an error for an absolute path, '%s'",
          (expectedDir) => {
            const outputTargetConfig: WebTypesConfig = { outFile: expectedDir };

            webTypesOutputTarget(outputTargetConfig).validate!({ rootDir: '' }, []);

            expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
            expect(consoleWarnSpy).toHaveBeenCalledWith(
              `webTypesOutputTarget - 'outFile' config value appears to be absolute: '${expectedDir}'. Using relative files is discouraged. See https://github.com/stencil-community/stencil-web-types?tab=readme-ov-file#outfile for information on configuring this field.`,
            );
          },
        );

        it.each([
          [normalize('./web-types.json'), normalize('~/one/two/web-types.json')],
          [normalize('../web-types.json'), normalize('~/one/web-types.json')],
          [normalize('../../web-types.json'), normalize('~/web-types.json')],
        ])("normalizes relative path '%s' against rootDir", async (relPath, expected) => {
          const outputTarget = webTypesOutputTarget({ outFile: relPath });

          outputTarget.validate!({ rootDir: normalize('~/one/two/') }, []);

          expect(await getWrittenPath(outputTarget)).toBe(expected);
        });

        it.each([
          '~',
          '/',
          '.',
          normalize('./.'),
          normalize('~/user/defined/directory/'),
          normalize('~/user/defined.directory/'),
          normalize('~/user.defined.directory/'),
          normalize('~/user.defined.directory/.'),
          normalize('/user/defined/directory/types.txt'),
          normalize('/user/defined/directory/no-trailing-slash'),
        ])("sets the filename if none is detected for '%s'", async (dirName) => {
          const expectedDir = join(`${dirName}`, 'web-types.json');
          const outputTarget = webTypesOutputTarget({ outFile: dirName });

          outputTarget.validate!({ rootDir: '' }, []);

          expect(await getWrittenPath(outputTarget)).toBe(expectedDir);
        });

        it('provides a reasonable default if the user does not provide a directory', async () => {
          const outputTarget = webTypesOutputTarget();

          outputTarget.validate!({ rootDir: '' }, []);

          expect(await getWrittenPath(outputTarget)).toBe('web-types.json');
        });

        it('does not warn or change the output path when validated more than once', async () => {
          const outputTargetConfig: WebTypesConfig = {};
          const outputTarget = webTypesOutputTarget(outputTargetConfig);
          const rootDir = normalize('/some/mocked/field');

          outputTarget.validate!({ rootDir }, []);
          outputTarget.validate!({ rootDir }, []);

          expect(consoleWarnSpy).not.toHaveBeenCalled();
          expect(outputTargetConfig).toEqual({});
          expect(await getWrittenPath(outputTarget)).toBe(join(rootDir, 'web-types.json'));
        });
      });
    });

    describe('Stencil Config validation', () => {
      it('does not throw when all required fields are set', () => {
        const config: Config = {
          rootDir: normalize('/some/mocked/field'),
        };

        expect(() => webTypesOutputTarget().validate!(config, [])).not.toThrow();
      });

      describe('no rootDir set', () => {
        const EXPECTED_ERR_MSG =
          'Unable to determine the Stencil root directory. Exiting without generating web types.';

        it('throws an error when the root dir is set to undefined', () => {
          expect(() => webTypesOutputTarget().validate!({ rootDir: undefined }, [])).toThrow(EXPECTED_ERR_MSG);
        });

        it('throws an error when the root dir is missing', () => {
          expect(() => webTypesOutputTarget().validate!({}, [])).toThrowError(EXPECTED_ERR_MSG);
        });
      });
    });
  });
});
