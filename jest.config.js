module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/tests"],
  clearMocks: true,
  setupFiles: ["dotenv/config"],
  testTimeout: 90000
};
