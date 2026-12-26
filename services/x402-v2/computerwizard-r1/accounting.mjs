/**
 * Jay's Money Machine v0.1 accounting helper.
 * Testnet revenue is strictly excluded from commercial revenue, while actual
 * computational and infrastructure expenses are recorded separately.
 */
export function recordMoneyMachineEntry({
  environment,
  network,
  grossAtomicAmount = '0',
  computeCostUsd = 0,
  infraCostUsd = 0,
  refundsUsd = 0,
  chargebacksUsd = 0,
  salesTaxUsd = 0,
  processorFeesUsd = 0,
  txHash = null
}) {
  const isTestnet = environment === 'testnet' || network === 'eip155:84532';
  const collectedRevenueUsd = isTestnet ? 0 : Number(grossAtomicAmount) / 1e6;
  const directFulfillmentCostsUsd = Number(computeCostUsd) + Number(infraCostUsd);
  const netProfitUsd = isTestnet
    ? -directFulfillmentCostsUsd
    : collectedRevenueUsd - refundsUsd - chargebacksUsd - salesTaxUsd - processorFeesUsd - directFulfillmentCostsUsd;

  return {
    environment: isTestnet ? 'testnet' : 'mainnet',
    network,
    txHash,
    commercialRevenueUsd: collectedRevenueUsd,
    operatingExpensesUsd: directFulfillmentCostsUsd,
    computeCostUsd: Number(computeCostUsd),
    infraCostUsd: Number(infraCostUsd),
    distributableProjectProfitUsd: isTestnet ? 0 : Math.max(0, netProfitUsd),
    netOperatingPositionUsd: netProfitUsd,
    JAY_PROFIT_SHARE_BPS: 10000,
    OTHER_PROFIT_SHARE_BPS: 0,
    AUTOMATIC_ACCOUNTING: true,
    AUTOMATIC_PAYOUT: false,
    AUTHORITY_CREATED: false
  };
}
