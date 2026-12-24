import type { Config } from '@stencil/core';
import { webTypesOutputTarget } from '@stencil-community/web-types-output-target';

export const config: Config = {
  namespace: 'example',
  outputTargets: [
    {
      type: 'www', // disable service workers
    },
    webTypesOutputTarget(),
  ],
};
