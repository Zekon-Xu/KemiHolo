/*
 * This file is auto-generated.  DO NOT MODIFY.
 * Using: C:\\Users\\Administrator\\AppData\\Local\\Android\\Sdk\\build-tools\\36.1.0\\aidl.exe -pC:\\Users\\Administrator\\AppData\\Local\\Android\\Sdk\\platforms\\android-36\\framework.aidl -IC:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\in -oC:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\out C:\\Users\\Administrator\\AppData\\Local\\Temp\\kemiholo-aidl-gen\\in\\com\\xiaomi\\xms\\wearable\\IServiceConnectedListener.aidl
 *
 * DO NOT CHECK THIS FILE INTO A CODE TREE (e.g. git, etc..).
 * ALWAYS GENERATE THIS FILE FROM UPDATED AIDL COMPILER
 * AS A BUILD INTERMEDIATE ONLY. THIS IS NOT SOURCE CODE.
 */
package com.xiaomi.xms.wearable;
// Declare any non-default types here with import statements
public interface IServiceConnectedListener extends android.os.IInterface
{
  /** Default implementation for IServiceConnectedListener. */
  public static class Default implements com.xiaomi.xms.wearable.IServiceConnectedListener
  {
    @Override
    public android.os.IBinder asBinder() {
      return null;
    }
  }
  /** Local-side IPC implementation stub class. */
  public static abstract class Stub extends android.os.Binder implements com.xiaomi.xms.wearable.IServiceConnectedListener
  {
    /** Construct the stub and attach it to the interface. */
    @SuppressWarnings("this-escape")
    public Stub()
    {
      this.attachInterface(this, DESCRIPTOR);
    }
    /**
     * Cast an IBinder object into an com.xiaomi.xms.wearable.IServiceConnectedListener interface,
     * generating a proxy if needed.
     */
    public static com.xiaomi.xms.wearable.IServiceConnectedListener asInterface(android.os.IBinder obj)
    {
      if ((obj==null)) {
        return null;
      }
      android.os.IInterface iin = obj.queryLocalInterface(DESCRIPTOR);
      if (((iin!=null)&&(iin instanceof com.xiaomi.xms.wearable.IServiceConnectedListener))) {
        return ((com.xiaomi.xms.wearable.IServiceConnectedListener)iin);
      }
      return new com.xiaomi.xms.wearable.IServiceConnectedListener.Stub.Proxy(obj);
    }
    @Override public android.os.IBinder asBinder()
    {
      return this;
    }
    @Override public boolean onTransact(int code, android.os.Parcel data, android.os.Parcel reply, int flags) throws android.os.RemoteException
    {
      java.lang.String descriptor = DESCRIPTOR;
      if (code == INTERFACE_TRANSACTION) {
        reply.writeString(descriptor);
        return true;
      }
      switch (code)
      {
        default:
        {
          return super.onTransact(code, data, reply, flags);
        }
      }
    }
    private static class Proxy implements com.xiaomi.xms.wearable.IServiceConnectedListener
    {
      private android.os.IBinder mRemote;
      Proxy(android.os.IBinder remote)
      {
        mRemote = remote;
      }
      @Override public android.os.IBinder asBinder()
      {
        return mRemote;
      }
      public java.lang.String getInterfaceDescriptor()
      {
        return DESCRIPTOR;
      }
    }
  }
  /** @hide */
  public static final java.lang.String DESCRIPTOR = "com.xiaomi.xms.wearable.IServiceConnectedListener";
}
