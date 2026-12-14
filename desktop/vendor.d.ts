declare module 'xlsx-calc' {
  const calculate: ((workbook: any, options?: { continue_after_error?: boolean }) => void) & { import_functions(functions: any): void };
  export default calculate;
}
