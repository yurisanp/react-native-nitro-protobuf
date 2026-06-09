module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.nitro.ts',
    '!src/**/__tests__/**',
    '!src/**/__mocks__/**',
  ],
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      { tsconfig: { module: 'commonjs', verbatimModuleSyntax: false, esModuleInterop: true } },
    ],
  },
  moduleNameMapper: {
    '^react-native-nitro-modules$':
      '<rootDir>/src/__mocks__/react-native-nitro-modules.ts',
  },
}
