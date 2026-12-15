// reviewed exports from the private artwork repository, grouped by identical source bytes
const SOURCE = 'moldea-ai/moldea-assets@fa02de616fba4337e48cb6be59c1e6a46ba40228';
// package covers ship in npm releases and can advance independently of the website
const PACKAGE_SOURCE = 'moldea-ai/moldea-assets@3146a04d86b9506ea6dba777cf7b8dd66d8fd238';

// a digest describes the approved source, even when its local filename differs
export const BRAND_ASSETS = [
  {
    source: `${SOURCE}:logo/icon-light.png`,
    size: 8653,
    sha256: '07f7b79b45e44951241154fa63becd26b3e973d83b0e83619150bdf834bcb773',
    copies: ['apps/website/public/logo/icon-light.png'],
  },
  {
    source: `${SOURCE}:logo/icon-dark.png`,
    size: 7317,
    sha256: '70420a876d014ca8f59fb25ecc8025d3423d19c8487c23f5b75ee038918cf9b4',
    copies: ['apps/website/public/logo/icon-dark.png'],
  },
  {
    source: `${SOURCE}:logo/logo-light.png`,
    size: 21757,
    sha256: 'e917679063feb41181bc3a302fec57132fb5d12305cac0c2c2c97f40474dc4a3',
    copies: ['apps/website/public/logo/logo-light.png'],
  },
  {
    source: `${SOURCE}:logo/logo-dark.png`,
    size: 18007,
    sha256: 'ae0f83365a7a0cd388836b54397114f65b5e59dfa8fba5221b4ee329cd7bb49d',
    copies: ['apps/website/public/logo/logo-dark.png'],
  },
  {
    source: `${SOURCE}:logo/wordmark-light.png`,
    size: 16967,
    sha256: '14cac7ddd99a43ad3219c7a838096d9c5e471115bbb89bd4a7a3adc4a14c27a6',
    copies: ['apps/website/public/logo/wordmark-light.png'],
  },
  {
    source: `${SOURCE}:logo/wordmark-dark.png`,
    size: 13930,
    sha256: '66bb10db024569e14261c8244d3d28af9268f2b01ce1763e79912d0e08ea584c',
    copies: ['apps/website/public/logo/wordmark-dark.png'],
  },
  {
    source: `${SOURCE}:favicon/cloud/favicon.ico`,
    size: 5871,
    sha256: 'b3c5b58adc98d1164c2a92ea0d7983dc65dab2f232362ab44e3a5251a58a62fb',
    copies: ['apps/website/public/favicon.ico'],
  },
  {
    source: `${SOURCE}:open-graph/ogimage.png`,
    size: 44655,
    sha256: 'a38d29d95540a5fd10739f62d068d95490a34321567aff9496f7540d2ea309e0',
    copies: ['apps/website/public/open-graph/ogimage.png'],
  },
  {
    source: `${PACKAGE_SOURCE}:open-graph/ogimage.png`,
    size: 185547,
    sha256: '46dcd7c19bae73eb5b0abae4c9cd36c0392da1c8b02a29d5cde8486dda8e3168',
    copies: [
      'projects/cli/cover.png',
      'projects/core/cover.png',
      'projects/repository/cover.png',
      'projects/repository-fs/cover.png',
      'projects/website-ui/cover.png',
    ],
  },
];
