import BusinessDetailsForm from "@/components/manager/BusinessDetailsForm";
import { getBusinessDetails } from "@/lib/settings";

export const dynamic = "force-dynamic";

export default async function BusinessDetailsPage() {
  const { value } = await getBusinessDetails();
  return <BusinessDetailsForm initial={value} />;
}
