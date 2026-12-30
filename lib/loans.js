"use strict";

const { todayIso, toFloat, toInt, toStr, validateDate, round, httpError } = require("./domain");

const LOAN_TYPES = [
  "Commercial Vehicle Loan",
  "New Vehicle Loan",
  "Used Vehicle Loan",
  "Refinance / Top-Up",
  "Private / Other",
];

const INTEREST_TYPES = ["Fixed", "Floating"];

/**
 * Standard reducing-balance monthly EMI formula.
 */
function calcEmi(principal, annualRatePct, months) {
  const P = Math.max(0, Number(principal) || 0);
  const N = Math.max(0, Math.trunc(Number(months) || 0));
  if (P <= 0 || N <= 0) return 0;
  const r = Math.max(0, Number(annualRatePct) || 0) / 12 / 100;
  if (r === 0) return round(P / N, 2);
  const factor = (1 + r) ** N;
  return round((P * r * factor) / (factor - 1), 2);
}

/**
 * Total interest payable across remaining months at given EMI / rate.
 */
function calcRemainingInterest(principal, annualRatePct, months, fixedEmi = null) {
  let bal = Math.max(0, Number(principal) || 0);
  const N = Math.max(0, Math.trunc(Number(months) || 0));
  if (bal <= 0 || N <= 0) return 0;
  const r = Math.max(0, Number(annualRatePct) || 0) / 12 / 100;
  const emi = fixedEmi && fixedEmi > 0 ? Number(fixedEmi) : calcEmi(bal, annualRatePct, N);
  let totalInterest = 0;
  for (let i = 0; i < N && bal > 0.01; i++) {
    const interest = round(bal * r, 2);
    let principalPart = round(emi - interest, 2);
    if (principalPart <= 0) break;
    if (i === N - 1 || principalPart >= bal) {
      totalInterest += interest;
      break;
    }
    totalInterest += interest;
    bal = round(bal - principalPart, 2);
  }
  return round(totalInterest, 2);
}

/**
 * Solve remaining tenure when keeping EMI fixed after a lump-sum principal reduction.
 */
function calcReducedTenure(newPrincipal, annualRatePct, currentEmi) {
  const P = Math.max(0, Number(newPrincipal) || 0);
  const emi = Number(currentEmi) || 0;
  if (P <= 0.01) return 0;
  if (emi <= 0) return 1;
  const r = Math.max(0, Number(annualRatePct) || 0) / 12 / 100;
  if (r === 0) return Math.max(1, Math.ceil(P / emi));
  const monthlyInterest = P * r;
  if (emi <= monthlyInterest) return Math.max(1, Math.ceil(P / Math.max(1, emi)));
  const n = -Math.log(1 - (r * P) / emi) / Math.log(1 + r);
  return Math.max(1, Math.ceil(n));
}

/**
 * Add months to a YYYY-MM-DD date while clamping to desired dueDay (1..28).
 */
function addMonthsWithDueDay(isoDate, monthsToAdd, dueDay = 5) {
  const parts = String(isoDate || todayIso()).split("-");
  const y = Number(parts[0]) || new Date().getFullYear();
  const m = (Number(parts[1]) || 1) - 1;
  const targetDay = Math.min(28, Math.max(1, Math.trunc(Number(dueDay) || 5)));
  const dt = new Date(Date.UTC(y, m + monthsToAdd, targetDay));
  return dt.toISOString().slice(0, 10);
}

/**
 * Compute next due date for an active loan based on start_date + paid EMIs count.
 */
function computeNextDueDate(loan) {
  if ((loan.status || "Active") === "Closed" || Number(loan.outstanding_principal) <= 0.01) {
    return "";
  }
  const baseStart = validateDate(loan.start_date, todayIso());
  const dueDay = Math.min(28, Math.max(1, toInt(loan.emi_due_day, 5)));
  const paidCount = Math.max(0, toInt(loan.paid_emis_count, 0));
  return addMonthsWithDueDay(baseStart, paidCount, dueDay);
}

function parseLoanPayload(body, existing = null) {
  const lenderName = toStr(body.lender_name);
  if (!lenderName) throw httpError("Lender / Bank name is required.", 400);

  let loanType = toStr(body.loan_type, "Commercial Vehicle Loan");
  if (!LOAN_TYPES.includes(loanType)) loanType = LOAN_TYPES[0];

  let interestType = toStr(body.interest_type, "Fixed");
  if (!INTEREST_TYPES.includes(interestType)) interestType = "Fixed";

  const principalAmount = round(Math.max(0, toFloat(body.principal_amount, 0)), 2);
  if (principalAmount <= 0) throw httpError("Loan amount (principal) must be greater than 0.", 400);

  const interestRate = round(Math.max(0, Math.min(60, toFloat(body.interest_rate, 0))), 2);
  const tenureMonths = Math.max(1, Math.min(240, toInt(body.tenure_months, 60)));
  const emiDueDay = Math.max(1, Math.min(28, toInt(body.emi_due_day, 5)));
  const startDate = validateDate(body.start_date, todayIso());

  const originalEmi = calcEmi(principalAmount, interestRate, tenureMonths);

  if (existing) {
    return {
      lender_name: lenderName,
      loan_account_no: toStr(body.loan_account_no),
      loan_type: loanType,
      interest_type: interestType,
      interest_rate: interestRate,
      principal_amount: principalAmount,
      tenure_months: tenureMonths,
      emi_due_day: emiDueDay,
      start_date: startDate,
      original_emi: originalEmi,
      notes: toStr(body.notes),
    };
  }

  return {
    lender_name: lenderName,
    loan_account_no: toStr(body.loan_account_no),
    loan_type: loanType,
    interest_type: interestType,
    interest_rate: interestRate,
    principal_amount: principalAmount,
    tenure_months: tenureMonths,
    emi_due_day: emiDueDay,
    start_date: startDate,
    original_emi: originalEmi,
    current_emi: originalEmi,
    outstanding_principal: principalAmount,
    total_principal_paid: 0,
    total_interest_paid: 0,
    paid_emis_count: 0,
    remaining_tenure_months: tenureMonths,
    status: "Active",
    rate_history: [
      { date: startDate, old_rate: interestRate, new_rate: interestRate, note: "Initial sanctioned rate" },
    ],
    notes: toStr(body.notes),
  };
}

/**
 * Preview effect of a lump-sum part-payment in the middle of the loan.
 */
function previewPartPayment(loan, extraAmount, strategy = "reduce_emi") {
  const P = Math.max(0, toFloat(loan.outstanding_principal, 0));
  const extra = round(Math.max(0, toFloat(extraAmount, 0)), 2);
  const rate = Math.max(0, toFloat(loan.interest_rate, 0));
  const remMonths = Math.max(0, toInt(loan.remaining_tenure_months, 0));
  const oldEmi = round(toFloat(loan.current_emi, calcEmi(P, rate, remMonths)), 2);
  const oldFutureInterest = calcRemainingInterest(P, rate, remMonths, oldEmi);

  const newPrincipal = round(Math.max(0, P - extra), 2);
  if (newPrincipal <= 0.01) {
    return {
      strategy: strategy === "reduce_tenure" ? "reduce_tenure" : "reduce_emi",
      closes_loan: true,
      extra_amount: round(Math.min(extra, P), 2),
      old_principal: P,
      new_principal: 0,
      old_emi: oldEmi,
      new_emi: 0,
      monthly_emi_saved: oldEmi,
      old_remaining_months: remMonths,
      new_remaining_months: 0,
      months_saved: remMonths,
      interest_saved: oldFutureInterest,
    };
  }

  const chosen = strategy === "reduce_tenure" ? "reduce_tenure" : "reduce_emi";
  let newEmi = oldEmi;
  let newRemainingMonths = remMonths;

  if (chosen === "reduce_emi") {
    newEmi = calcEmi(newPrincipal, rate, Math.max(1, remMonths));
  } else {
    newRemainingMonths = calcReducedTenure(newPrincipal, rate, oldEmi);
  }

  const newFutureInterest = calcRemainingInterest(newPrincipal, rate, newRemainingMonths, newEmi);
  return {
    strategy: chosen,
    closes_loan: false,
    extra_amount: extra,
    old_principal: P,
    new_principal: newPrincipal,
    old_emi: oldEmi,
    new_emi: newEmi,
    monthly_emi_saved: round(Math.max(0, oldEmi - newEmi), 2),
    old_remaining_months: remMonths,
    new_remaining_months: newRemainingMonths,
    months_saved: Math.max(0, remMonths - newRemainingMonths),
    interest_saved: round(Math.max(0, oldFutureInterest - newFutureInterest), 2),
  };
}

/**
 * Generate remaining pending EMI amortization schedule from current loan state.
 */
function buildPendingSchedule(loan, maxRows = 120) {
  if ((loan.status || "Active") === "Closed" || toFloat(loan.outstanding_principal) <= 0.01) {
    return [];
  }
  const rows = [];
  let bal = toFloat(loan.outstanding_principal);
  const rate = Math.max(0, toFloat(loan.interest_rate));
  const r = rate / 12 / 100;
  const emi = toFloat(loan.current_emi) || calcEmi(bal, rate, loan.remaining_tenure_months);
  const rem = Math.max(1, toInt(loan.remaining_tenure_months, 1));
  const paidCount = Math.max(0, toInt(loan.paid_emis_count, 0));
  const dueDay = Math.min(28, Math.max(1, toInt(loan.emi_due_day, 5)));
  const startDate = validateDate(loan.start_date, todayIso());

  const count = Math.min(rem, maxRows);
  for (let i = 0; i < count && bal > 0.01; i++) {
    const interest = round(bal * r, 2);
    let principal = round(emi - interest, 2);
    let payment = emi;
    if (i === rem - 1 || principal >= bal) {
      principal = round(bal, 2);
      payment = round(principal + interest, 2);
    } else if (principal < 0) {
      principal = 0;
    }
    const closing = round(Math.max(0, bal - principal), 2);
    rows.push({
      emi_number: paidCount + i + 1,
      due_date: addMonthsWithDueDay(startDate, paidCount + i, dueDay),
      opening_balance: round(bal, 2),
      emi_amount: round(payment, 2),
      principal_component: principal,
      interest_component: interest,
      closing_balance: closing,
    });
    bal = closing;
  }
  return rows;
}

/**
 * Deterministically replay all loan_payments in chronological order to compute
 * exact loan state (guarantees zero drift if a payment is deleted).
 */
function replayLoanState(loan, payments) {
  const sorted = [...payments].sort((a, b) => {
    const dDiff = String(a.date || "").localeCompare(String(b.date || ""));
    if (dDiff !== 0) return dDiff;
    return toInt(a.id) - toInt(b.id);
  });

  const initialRate =
    Array.isArray(loan.rate_history) && loan.rate_history.length > 0
      ? toFloat(loan.rate_history[0].new_rate, toFloat(loan.interest_rate))
      : toFloat(loan.interest_rate);

  let principal = round(toFloat(loan.principal_amount, 0), 2);
  let rate = round(Math.max(0, initialRate), 2);
  let remMonths = Math.max(1, toInt(loan.tenure_months, 60));
  let currentEmi = calcEmi(principal, rate, remMonths);
  let paidEmis = 0;
  let totalPrincipalPaid = 0;
  let totalInterestPaid = 0;
  let status = "Active";
  const rateHistory = [
    {
      date: validateDate(loan.start_date, todayIso()),
      old_rate: rate,
      new_rate: rate,
      note: "Initial sanctioned rate",
    },
  ];

  for (const p of sorted) {
    if (p.payment_type === "Rate Change") {
      const nextRate = round(Math.max(0, toFloat(p.new_rate, rate)), 2);
      rateHistory.push({
        date: p.date,
        old_rate: rate,
        new_rate: nextRate,
        note: p.notes || "Floating rate adjustment",
      });
      rate = nextRate;
      if (principal > 0.01 && remMonths > 0) {
        currentEmi = calcEmi(principal, rate, remMonths);
      }
    } else if (p.payment_type === "EMI") {
      const r = rate / 12 / 100;
      const interest = round(principal * r, 2);
      const amt = round(toFloat(p.amount, currentEmi), 2);
      let principalComp = round(Math.max(0, amt - interest), 2);
      if (remMonths <= 1 || principalComp >= principal) {
        principalComp = principal;
        principal = 0;
        remMonths = 0;
        currentEmi = 0;
        status = "Closed";
      } else {
        principal = round(Math.max(0, principal - principalComp), 2);
        remMonths = Math.max(0, remMonths - 1);
      }
      totalPrincipalPaid = round(totalPrincipalPaid + principalComp, 2);
      totalInterestPaid = round(totalInterestPaid + Math.min(interest, amt), 2);
      paidEmis += 1;
    } else if (p.payment_type === "Part-Payment" || p.payment_type === "Foreclosure") {
      const extra = round(Math.min(principal, Math.max(0, toFloat(p.amount, 0))), 2);
      principal = round(Math.max(0, principal - extra), 2);
      totalPrincipalPaid = round(totalPrincipalPaid + extra, 2);
      if (principal <= 0.01 || p.payment_type === "Foreclosure") {
        principal = 0;
        remMonths = 0;
        currentEmi = 0;
        status = "Closed";
      } else if (p.strategy === "reduce_tenure") {
        remMonths = calcReducedTenure(principal, rate, currentEmi);
      } else {
        currentEmi = calcEmi(principal, rate, Math.max(1, remMonths));
      }
    }
  }

  // If no Rate Change payment exists but user edited the base rate on an unpaid loan, honor it
  const hasRateChanges = sorted.some((p) => p.payment_type === "Rate Change");
  if (!hasRateChanges && sorted.length === 0) {
    rate = round(Math.max(0, toFloat(loan.interest_rate, rate)), 2);
    currentEmi = calcEmi(principal, rate, remMonths);
    rateHistory[0].old_rate = rate;
    rateHistory[0].new_rate = rate;
  }

  return {
    interest_rate: rate,
    outstanding_principal: principal,
    remaining_tenure_months: remMonths,
    current_emi: currentEmi,
    original_emi: calcEmi(loan.principal_amount, hasRateChanges ? initialRate : rate, loan.tenure_months),
    paid_emis_count: paidEmis,
    total_principal_paid: totalPrincipalPaid,
    total_interest_paid: totalInterestPaid,
    status,
    rate_history: rateHistory,
  };
}

function enrichLoan(loan, vehicle = null, payments = []) {
  const nextDue = computeNextDueDate(loan);
  const today = todayIso();
  let daysToDue = null;
  if (nextDue) {
    const a = new Date(`${nextDue}T00:00:00Z`).getTime();
    const b = new Date(`${today}T00:00:00Z`).getTime();
    daysToDue = Math.round((a - b) / 86400000);
  }
  const origPrincipal = Math.max(0, toFloat(loan.principal_amount, 0));
  const outstanding = Math.max(0, toFloat(loan.outstanding_principal, 0));
  const repaidPct = origPrincipal > 0 ? round(Math.min(100, ((origPrincipal - outstanding) / origPrincipal) * 100), 1) : 100;
  const remainingInterest =
    (loan.status || "Active") === "Closed"
      ? 0
      : calcRemainingInterest(outstanding, loan.interest_rate, loan.remaining_tenure_months, loan.current_emi);
  const partPaymentsTotal = round(
    payments
      .filter((p) => p.payment_type === "Part-Payment" || p.payment_type === "Foreclosure")
      .reduce((s, p) => s + toFloat(p.amount), 0),
    2
  );
  const emiReduction = round(Math.max(0, toFloat(loan.original_emi) - toFloat(loan.current_emi)), 2);

  return {
    ...loan,
    vehicle_name: vehicle?.name || "",
    vehicle_reg_no: vehicle?.reg_no || "",
    next_due_date: nextDue,
    days_to_due: daysToDue,
    is_overdue: daysToDue !== null && daysToDue < 0,
    is_due_soon: daysToDue !== null && daysToDue >= 0 && daysToDue <= 10,
    repaid_pct: repaidPct,
    estimated_remaining_interest: remainingInterest,
    part_payments_total: partPaymentsTotal,
    emi_reduced_by: (loan.status || "Active") === "Active" ? emiReduction : 0,
    payment_count: payments.length,
  };
}

function summarizeLoans(enrichedLoans) {
  const active = enrichedLoans.filter((l) => (l.status || "Active") === "Active");
  const nextLoan = active
    .filter((l) => l.next_due_date)
    .sort((a, b) => a.next_due_date.localeCompare(b.next_due_date))[0] || null;
  return {
    total_loans: enrichedLoans.length,
    active_loans: active.length,
    closed_loans: enrichedLoans.length - active.length,
    total_outstanding_principal: round(active.reduce((s, l) => s + toFloat(l.outstanding_principal), 0), 2),
    total_monthly_emi: round(active.reduce((s, l) => s + toFloat(l.current_emi), 0), 2),
    total_pending_emis: active.reduce((s, l) => s + toInt(l.remaining_tenure_months, 0), 0),
    total_paid_emis: enrichedLoans.reduce((s, l) => s + toInt(l.paid_emis_count, 0), 0),
    total_interest_paid: round(enrichedLoans.reduce((s, l) => s + toFloat(l.total_interest_paid), 0), 2),
    total_part_payments: round(enrichedLoans.reduce((s, l) => s + toFloat(l.part_payments_total), 0), 2),
    next_emi_due_date: nextLoan ? nextLoan.next_due_date : "",
    next_emi_amount: nextLoan ? nextLoan.current_emi : 0,
    next_emi_vehicle: nextLoan ? (nextLoan.vehicle_reg_no || nextLoan.vehicle_name) : "",
  };
}

module.exports = {
  LOAN_TYPES,
  INTEREST_TYPES,
  calcEmi,
  calcRemainingInterest,
  calcReducedTenure,
  addMonthsWithDueDay,
  computeNextDueDate,
  parseLoanPayload,
  previewPartPayment,
  buildPendingSchedule,
  replayLoanState,
  enrichLoan,
  summarizeLoans,
};
