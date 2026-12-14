export const supplierFields = [
  { key: 'supplierName', label: 'Name of the supplier', max: 160 },
  { key: 'idNumber', label: 'ID number', max: 40 },
  { key: 'bankAccountNumber', label: 'Bank account number', max: 50 },
  { key: 'bank', label: 'Bank', max: 100 },
  { key: 'branch', label: 'Branch', max: 100 },
  { key: 'sex', label: 'Male or female', options: ['Male', 'Female'] },
  { key: 'studentCount', label: 'Number of students', number: true },
  { key: 'classes', label: 'Classes', max: 160 },
  { key: 'mobileNumber', label: 'Mobile number', phone: true },
  { key: 'whatsappNumber', label: 'WhatsApp number', phone: true },
];
